import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  apiReleaseServed,
  awaitApiRelease,
  main,
  probeSection,
} from '../../scripts/ci/await-fast-publish-api-release.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(path.join(repoRoot, '.github/workflows/fast-publish-section.yml'), 'utf8');
const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

function jobBlock(name) {
  const start = workflow.indexOf(`\n  ${name}:`, workflow.indexOf('\njobs:'));
  assert.ok(start >= 0, `job ${name} missing`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n  [A-Za-z_][A-Za-z0-9_-]*:/u);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Corpo `run: |` dello step con quel nome, dedentato di 10 spazi. */
function stepRun(job, stepName) {
  const at = job.indexOf(`- name: ${stepName}`);
  assert.ok(at >= 0, `step ${stepName} missing`);
  const rest = job.slice(at);
  const runAt = rest.indexOf('        run: |\n');
  assert.ok(runAt >= 0, `run of ${stepName} missing`);
  const lines = rest.slice(runAt + '        run: |\n'.length).split('\n');
  const body = [];
  for (const line of lines) {
    if (line.trim() !== '' && !line.startsWith('          ')) break;
    body.push(line.startsWith('          ') ? line.slice(10) : line);
  }
  return body.join('\n');
}

function withRoot(prefix, fn) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try { return fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

async function withRootAsync(prefix, fn) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try { return await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

const served = (over = {}) => ({ skipped: null, apiCommit: COMMIT, edgeCommit: COMMIT, pendingEdgeFlip: false, ...over });

// ───────── helper: release globale, non per sezione ─────────

test('release servita: manifest API ed edge sul commit (o discendente), nessun flip pendente', () => {
  assert.equal(apiReleaseServed(served(), { expectedCommit: COMMIT }).served, true);
  assert.equal(apiReleaseServed(served({ apiCommit: OTHER }), { expectedCommit: COMMIT }).served, false);
  assert.equal(apiReleaseServed(served({ edgeCommit: OTHER }), { expectedCommit: COMMIT }).served, false);
  assert.equal(apiReleaseServed(served({ pendingEdgeFlip: true }), { expectedCommit: COMMIT }).served, false);
  assert.equal(apiReleaseServed(served({ skipped: 'budget esaurito' }), { expectedCommit: COMMIT }).served, false);
  const descendant = (actual, expected) => actual === OTHER && expected === COMMIT;
  assert.equal(apiReleaseServed(served({ apiCommit: OTHER, edgeCommit: OTHER }), { expectedCommit: COMMIT, isDescendant: descendant }).served, true);
});

test('la copertura per-sezione NON blocca la release globale: resta al finalize', () => {
  const report = served({ sectionStatuses: { 'canton-ti': 'live' }, sections: [{ section: 'canton-ti', pageManifest: 'unknown', expectedMissingPagePaths: ['/x/'] }] });
  assert.equal(apiReleaseServed(report, { expectedCommit: COMMIT }).served, true);
});

test('attesa: ritenta finche la release non e servita e non tiene nessuno slot', async () => {
  let clock = 0;
  const reports = [served({ apiCommit: OTHER }), served({ edgeCommit: OTHER }), served()];
  const calls = [];
  const sleeps = [];
  const result = await awaitApiRelease({
    section: 'canton-ti',
    expectedCommit: COMMIT,
    waitMs: 10 * 60_000,
    retryDelayMs: 30_000,
    reconcileImpl: async (args) => { calls.push(args); return reports[calls.length - 1]; },
    isDescendant: () => false,
    sleepImpl: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    log: () => {},
  });
  assert.deepEqual({ served: result.served, timedOut: result.timedOut, attempts: result.attempts }, { served: true, timedOut: false, attempts: 3 });
  assert.deepEqual(sleeps, [30_000, 30_000]);
  assert.ok(calls.every((c) => c.sectionIds.length === 1 && c.sectionIds[0] === 'canton-ti' && c.checkLandingContent === false));
});

test('timeout: non lancia, dichiara timedOut e rispetta il tetto', async () => {
  let clock = 0;
  const result = await awaitApiRelease({
    section: 'canton-ti',
    expectedCommit: COMMIT,
    waitMs: 5 * 60_000,
    retryDelayMs: 60_000,
    reconcileImpl: async () => served({ apiCommit: OTHER }),
    isDescendant: () => false,
    sleepImpl: async (ms) => { clock += ms; },
    now: () => clock,
    log: () => {},
  });
  assert.equal(result.served, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.attempts, 5);
  assert.match(result.reason, /non servita entro 300000ms/u);
  assert.ok(clock <= 5 * 60_000, 'nessuna attesa oltre il tetto');
});

test('un errore HTTP transitorio non interrompe l attesa', async () => {
  let clock = 0;
  let n = 0;
  const result = await awaitApiRelease({
    section: 'canton-ti',
    expectedCommit: COMMIT,
    waitMs: 5 * 60_000,
    reconcileImpl: async () => { n += 1; if (n === 1) throw new Error('HTTP 503'); return served(); },
    isDescendant: () => false,
    sleepImpl: async (ms) => { clock += ms; },
    now: () => clock,
    log: () => {},
  });
  assert.equal(result.served, true);
  assert.equal(result.attempts, 2);
});

test('input non validi falliscono forte (errore di configurazione, non di attesa)', async () => {
  await assert.rejects(awaitApiRelease({ section: '', expectedCommit: COMMIT }), /section/u);
  await assert.rejects(awaitApiRelease({ section: 'canton-ti', expectedCommit: 'abc' }), /SHA completa/u);
  await assert.rejects(awaitApiRelease({ section: 'canton-ti', expectedCommit: COMMIT, waitMs: 0 }), /waitMs/u);
});

test('main scrive release_served/readiness_timeout e non fallisce su un timeout', async () => {
  await withRootAsync('f1-await-main-', async (root) => {
    const out = path.join(root, 'out');
    writeFileSync(out, '');
    const logs = [];
    const orig = console.log;
    console.log = (m) => logs.push(m);
    try {
      const timedOut = await main({ GITHUB_OUTPUT: out, SECTION: 'canton-ti', EXPECTED_API_COMMIT: COMMIT },
        { awaitImpl: async () => ({ served: false, timedOut: true, attempts: 9, reason: 'release API x non servita entro 1ms: y' }) });
      assert.equal(timedOut.timedOut, true);
      assert.equal(readFileSync(out, 'utf8'), 'release_served=false\nreadiness_timeout=true\n');
      writeFileSync(out, '');
      await main({ GITHUB_OUTPUT: out, SECTION: 'canton-ti', EXPECTED_API_COMMIT: COMMIT },
        { awaitImpl: async () => ({ served: true, timedOut: false, attempts: 1, reason: 'ok' }) });
      assert.equal(readFileSync(out, 'utf8'), 'release_served=true\nreadiness_timeout=false\n');
    } finally {
      console.log = orig;
    }
    assert.ok(logs.some((l) => /::warning::/u.test(l)), 'il timeout e un warning, non un errore');
  });
});

// ───────── step reale del workflow: env e comando veri, runner finto ─────────

function stepBlock(job, stepName) {
  const at = job.indexOf(`- name: ${stepName}`);
  assert.ok(at >= 0, `step ${stepName} missing`);
  const rest = job.slice(at + 1);
  const next = rest.search(/\n      - name: /u);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Esegue il `run:` vero dello step con `node` finto che registra env e argomenti. */
function runAwaitStep(root, { finalMatrix, apiCommit = COMMIT }) {
  const step = stepBlock(jobBlock('await_api_release'), 'Wait for the served API release outside the section slot');
  const command = /^        run: (.+)$/mu.exec(step)?.[1];
  assert.ok(command, 'lo step deve avere un run a una riga');
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const nodeLog = path.join(root, 'node.log');
  writeFileSync(path.join(bin, 'node'), `#!/usr/bin/env bash\necho "node $* FINAL_MATRIX=$FINAL_MATRIX EXPECTED=$EXPECTED_API_COMMIT WAIT=$FAST_PUBLISH_API_WAIT_MS" >> "${nodeLog}"\n`);
  chmodSync(path.join(bin, 'node'), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: root, FINAL_MATRIX: finalMatrix, EXPECTED_API_COMMIT: apiCommit, FAST_PUBLISH_API_WAIT_MS: /FAST_PUBLISH_API_WAIT_MS: '(\d+)'/u.exec(step)[1] };
  const result = spawnSync('bash', ['-c', command], { cwd: repoRoot, encoding: 'utf8', env });
  let calls = '';
  try { calls = readFileSync(nodeLog, 'utf8'); } catch { /* nessuna chiamata */ }
  return { result, calls };
}

test('step del workflow: un solo processo node, con matrix finale, commit e tetto di 25 minuti', () => withRoot('f1-await-yaml-', (root) => {
  const matrix = JSON.stringify([{ section: 'canton-vd' }, { section: 'canton-be' }]);
  const { result, calls } = runAwaitStep(root, { finalMatrix: matrix });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(calls.trim().split('\n').length, 1, 'un solo processo node per tutte le sezioni');
  assert.match(calls.trim(), /^node scripts\/ci\/await-fast-publish-api-release\.mjs FINAL_MATRIX=.*canton-vd.*canton-be.* EXPECTED=a{40} WAIT=1500000$/u);
}));

test('probeSection: la prima sezione in ordine alfabetico, senza doppioni; vuota = nessuna', () => {
  assert.equal(probeSection(JSON.stringify([{ section: 'canton-vd' }, { section: 'canton-be', ids: ['x'] }, { section: 'canton-vd' }])), 'canton-be');
  assert.equal(probeSection('[]'), null);
  assert.equal(probeSection(''), null);
  assert.equal(probeSection(JSON.stringify([{ ids: [] }, null])), null);
  assert.throws(() => probeSection('{"section":"canton-be"}'), /array JSON/u);
});

test('main: matrix finale vuota = release_served=true senza alcuna attesa HTTP', async () => {
  await withRootAsync('f1-await-empty-', async (root) => {
    const out = path.join(root, 'out');
    writeFileSync(out, '');
    const orig = console.log;
    console.log = () => {};
    try {
      const result = await main({ GITHUB_OUTPUT: out, FINAL_MATRIX: '[]', EXPECTED_API_COMMIT: COMMIT },
        { awaitImpl: async () => { throw new Error('non deve attendere'); } });
      assert.equal(result.served, true);
    } finally {
      console.log = orig;
    }
    assert.equal(readFileSync(out, 'utf8'), 'release_served=true\nreadiness_timeout=false\n');
  });
});

test('main: sonda la prima sezione della matrix e passa commit e tetto all attesa', async () => {
  await withRootAsync('f1-await-probe-', async (root) => {
    const out = path.join(root, 'out');
    writeFileSync(out, '');
    let seen;
    await main({ GITHUB_OUTPUT: out, FINAL_MATRIX: JSON.stringify([{ section: 'canton-zh' }, { section: 'canton-ag' }]), EXPECTED_API_COMMIT: COMMIT, FAST_PUBLISH_API_WAIT_MS: '1500000' },
      { awaitImpl: async (args) => { seen = args; return { served: true, timedOut: false, attempts: 1, reason: 'ok' }; } });
    assert.equal(seen.section, 'canton-ag');
    assert.equal(seen.expectedCommit, COMMIT);
    assert.equal(seen.waitMs, 1_500_000);
  });
});

// ───────── struttura: l attesa lunga e fuori dallo slot ─────────

test('il job di attesa non ha concurrency ne credenziali e parte solo con wait_api', () => {
  const job = jobBlock('await_api_release');
  assert.doesNotMatch(job, /^    concurrency:/mu, 'senza concurrency: non occupa nessuno slot di sezione');
  assert.doesNotMatch(job, /matrix:/u, 'un solo job per run, non una gamba per sezione');
  assert.doesNotMatch(job, /FIREBASE|R2_|CF_API_TOKEN|load-rc-env|npm-ci-retry/u, 'solo letture HTTP: nessun secret e nessun install');
  assert.match(job, /needs: \[resolve, coordinate_api_release\]/u);
  assert.match(job, /needs\.coordinate_api_release\.outputs\.wait_api == 'true'/u);
  assert.match(job, /if: \$\{\{ !cancelled\(\) && needs\.coordinate_api_release\.result == 'success' && needs\.coordinate_api_release\.outputs\.wait_api == 'true' \}\}/u, 'dry-run e API gia pronta: wait_api e false, il job non parte');
  assert.match(job, /readiness_timeout: \$\{\{ steps\.await\.outputs\.readiness_timeout \}\}/u);
  assert.ok(workflow.indexOf('\n  coordinate_api_release:') < workflow.indexOf('\n  await_api_release:'));
  assert.ok(workflow.indexOf('\n  await_api_release:') < workflow.indexOf('\n  finalize:'));
});

test('il finalize dipende dall attesa ma non ne eredita il fallimento, e sotto slot attende al massimo 10 minuti', () => {
  const finalize = jobBlock('finalize');
  assert.match(finalize, /needs: \[resolve, stage, coordinate_api_release, await_api_release\]/u);
  assert.doesNotMatch(finalize, /needs\.await_api_release\.result/u, 'un job di attesa saltato o fallito non deve bloccare il finalize');
  assert.match(finalize, /!cancelled\(\) &&/u);
  assert.match(finalize, /FAST_PUBLISH_API_WAIT_MS: \$\{\{ needs\.await_api_release\.outputs\.readiness_timeout == 'true' && '60000' \|\| '600000' \}\}/u);
  assert.match(finalize, /FAST_PUBLISH_API_WAIT_MS: '600000'/u);
  assert.doesNotMatch(finalize, /5400000|1500000/u, 'nessuna attesa lunga sotto slot: solo la verifica breve');
  // L attesa breve precede sempre il render; se scade, la recovery esistente la raccoglie (test sotto).
  const render = finalize.indexOf('- name: Render and finalize latest section pages');
  assert.ok(finalize.indexOf('id: wait_slot_api') < render);
  assert.ok(finalize.indexOf('id: wait_recovered_api') < render);
});

// ───────── budget: 25 minuti, recovery come rete ─────────

test('il budget di attesa e 25 minuti nel workflow e nei default dei due script', () => {
  const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8');
  assert.match(jobBlock('await_api_release'), /FAST_PUBLISH_API_WAIT_MS: '1500000'/u);
  assert.match(read('scripts/ci/wait-fast-publish-api-readiness.mjs'), /DEFAULT_WAIT_MS = 25 \* 60 \* 1000;/u);
  assert.match(read('scripts/ci/await-fast-publish-api-release.mjs'), /DEFAULT_WAIT_MS = 25 \* 60 \* 1000;/u);
  assert.doesNotMatch(workflow, /5400000/u, 'nessuna attesa da 90 minuti nel workflow');
});

test('allo scadere il finalize non rende e accoda la recovery: il timeout non perde la pubblicazione', () => {
  const finalize = jobBlock('finalize');
  const render = finalize.indexOf('- name: Render and finalize latest section pages');
  const queue = finalize.indexOf('- name: Queue recovery after API readiness timeout');
  const renderStep = finalize.slice(render, finalize.indexOf('\n      - name:', render + 1));
  assert.doesNotMatch(renderStep, /always\(\)/u, 'il render e saltato se l attesa fallisce: non pubblica senza API');
  const queueStep = finalize.slice(queue, finalize.indexOf('\n      - name:', queue + 1));
  assert.match(queueStep, /if: always\(\) && needs\.resolve\.outputs\.dry != 'true' && \(steps\.wait_recovered_api\.outputs\.readiness_timeout == 'true' \|\| steps\.wait_slot_api\.outputs\.readiness_timeout == 'true'\)/u);
  assert.match(queueStep, /fast-publish-section-readiness-recovery\.sh/u);
});

// ───────── rilievi di review (PR #110) ─────────

test('un coordinator fallito dopo `decision` non avvia l attesa: stessa condizione di risultato del finalize', () => {
  // Gli output di un job fallito restano visibili ai dipendenti: wait_api=true scritto da `decision`
  // sopravvive a un `Dispatch publish-api` fallito. Il finalize non parte in quel caso, quindi
  // un'attesa di 25 minuti sarebbe a vuoto: il job di attesa deve richiedere result == 'success'.
  const coordinator = jobBlock('coordinate_api_release');
  const decisionAt = coordinator.indexOf('id: decision');
  const dispatchAt = coordinator.indexOf('- name: Dispatch publish-api for the staged release');
  assert.ok(decisionAt >= 0 && dispatchAt > decisionAt, 'il dispatch segue lo step che scrive wait_api e puo fallire');
  assert.match(coordinator, /wait_api: \$\{\{ steps\.decision\.outputs\.wait_api \}\}/u);
  assert.match(jobBlock('await_api_release'), /needs\.coordinate_api_release\.result == 'success'/u);
  assert.match(jobBlock('finalize'), /needs\.coordinate_api_release\.result == 'success' \|\| needs\.coordinate_api_release\.result == 'skipped'/u);
});

test('la scadenza del job non precede mai l attesa: timeout del job >= step di setup + attesa + 5 minuti', () => {
  const job = jobBlock('await_api_release');
  const jobMinutes = Number(/^    timeout-minutes: (\d+)$/mu.exec(job)?.[1]);
  const stepMinutes = (name) => Number(new RegExp(`- name: ${name}\\n {8}timeout-minutes: (\\d+)\\n`, 'u').exec(job)?.[1]);
  const checkout = stepMinutes('Checkout workflow source');
  const setup = stepMinutes('Setup Node');
  const waitMinutes = Number(/FAST_PUBLISH_API_WAIT_MS: '(\d+)'/u.exec(job)?.[1]) / 60_000;
  assert.ok(checkout > 0 && setup > 0, 'checkout e setup-node hanno un tetto proprio');
  assert.equal(waitMinutes, 25);
  assert.ok(jobMinutes >= checkout + setup + waitMinutes + 5,
    `job ${jobMinutes} min < ${checkout} + ${setup} + ${waitMinutes} + 5: il job potrebbe scadere senza readiness_timeout`);
});

test('nessuna concurrency per release attesa: con queue single il pending sostituito non riceverebbe il proprio esito', () => {
  // Prova per costruzione: un gruppo per release con `queue: single` cancella il job pending piu vecchio
  // (nessun output per la sua run); con `queue: max` ogni run riceve l esito ma le attese dello stesso gruppo
  // si serializzano (in caso di timeout la N-esima run vede l esito dopo N x 25 minuti). Inoltre l helper
  // accetta come servita una release discendente (apiReleaseServed), quindi release diverse si risolvono insieme.
  assert.doesNotMatch(jobBlock('await_api_release'), /^    concurrency:/mu);
});
