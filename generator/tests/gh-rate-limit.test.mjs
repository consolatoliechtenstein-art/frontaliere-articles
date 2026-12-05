/**
 * gh-rate-limit.test.mjs — le letture dei gate PR sopravvivono al bucket REST
 * esaurito del GITHUB_TOKEN (2026-09-25, 06:58-07:10 UTC), e i gate che le
 * usano restano fail-closed quando il reset e' lontano.
 *
 * Tre livelli, tutti ESEGUITI e non greppati:
 *   1. l'helper `scripts/ci/lib/gh-rate-limit.mjs` con `gh`, orologio e sonno
 *      iniettati;
 *   2. la sua CLI e lo step «Resolve review input revision» di `tests.yml`,
 *      estratto dallo YAML vero ed eseguito con un `gh` finto;
 *   3. `review-gate.mjs` e `generator-ci-gate.mjs` lanciati con un `gh` finto
 *      che risponde 403 da rate limit: dal 2026-12-05 chiudono VERDE in
 *      fail-open esplicito (scelta del proprietario) se non hanno letto un
 *      verdetto negativo, e restano rossi se lo hanno letto.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GATE_FAIL_OPEN_REASON,
  GATE_RATE_LIMIT_MAX_WAIT_MS,
  GATE_RATE_LIMIT_OPTIONS,
  GitHubRateLimitError,
  ghWithRateLimitRetry,
  isPrimaryRateLimitError,
  isSecondaryRateLimitError,
  parseRateLimitMarker,
  rateLimitMarker,
  RATE_LIMIT_MAX_WAIT_MS,
  reportGateFailOpen,
  SECONDARY_RATE_LIMIT_WAIT_MS,
} from '../../scripts/ci/lib/gh-rate-limit.mjs';
import { pollDelayMs, POLL_BASE_MS, POLL_MAX_MS } from '../../scripts/ci/generator-ci-gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HELPER = path.join(ROOT, 'scripts/ci/lib/gh-rate-limit.mjs');
const RATE_LIMIT_STDERR = 'gh: API rate limit exceeded for installation. If you reach out to GitHub Support for help, please include the request ID CC40:299409 (HTTP 403)';
const NOW_MS = Date.parse('2026-09-25T07:00:00Z');
const NOW_S = NOW_MS / 1000;

function ghError(stderr, status = 1) {
  const error = new Error(`Command failed: gh\n${stderr}`);
  error.status = status;
  error.stderr = stderr;
  error.stdout = '';
  return error;
}

/**
 * `exec` finto: `rate_limit` risponde con `bucket`, ogni altra chiamata
 * consuma la prossima risposta di `responses` (stringa = stdout, Error =
 * lancio). Registra ogni chiamata.
 */
function fakeExec({ responses = [], bucket = null, rateLimitError = false } = {}) {
  const calls = [];
  const queue = [...responses];
  const exec = (bin, args) => {
    calls.push([bin, ...args].join(' '));
    if (args[0] === 'api' && args[1] === 'rate_limit') {
      if (rateLimitError) throw ghError('gh: boom');
      return JSON.stringify({ resources: { core: bucket, graphql: { remaining: 5000, reset: NOW_S + 3600 } } });
    }
    const next = queue.shift();
    if (next instanceof Error) throw next;
    if (next === undefined) throw new Error(`risposta non prevista per ${args.join(' ')}`);
    return next;
  };
  return { exec, calls };
}

function harness(over = {}) {
  const logs = [];
  const sleeps = [];
  return {
    logs,
    sleeps,
    options: {
      now: () => NOW_MS,
      sleep: (ms) => sleeps.push(ms),
      random: () => 0,
      jitterMaxMs: 0,
      budget: { waits: 1 },
      log: (line) => logs.push(line),
      context: 'test-gate',
      ...over,
    },
  };
}

// ── 1. helper ───────────────────────────────────────────────────────────────

test('riconosce il solo rate limit PRIMARIO', () => {
  assert.equal(isPrimaryRateLimitError(RATE_LIMIT_STDERR), true);
  assert.equal(isPrimaryRateLimitError('API rate limit already exceeded for installation ID 1'), true);
  assert.equal(isPrimaryRateLimitError('You have exceeded a secondary rate limit. Please wait'), false);
  assert.equal(isPrimaryRateLimitError('gh: Resource not accessible by integration (HTTP 403)'), false);
  assert.equal(isPrimaryRateLimitError(''), false);
});

test('il marker macchina fa andata e ritorno, anche senza reset', () => {
  assert.deepEqual(parseRateLimitMarker(`x ${rateLimitMarker({ resource: 'core', resetAt: 1790320500 })} y`), { resource: 'core', resetAt: 1790320500 });
  assert.deepEqual(parseRateLimitMarker(rateLimitMarker({ resource: 'core', resetAt: 0 })), { resource: 'core', resetAt: 0 });
  assert.equal(parseRateLimitMarker('API rate limit exceeded'), null);
});

test('successo: una chiamata sola, stdout invariato, nessuna lettura di rate_limit', () => {
  const { exec, calls } = fakeExec({ responses: ['{"ok":true}'] });
  const h = harness();
  assert.equal(ghWithRateLimitRetry(['api', 'repos/o/r/pulls/1'], { ...h.options, exec }), '{"ok":true}');
  assert.deepEqual(calls, ['gh api repos/o/r/pulls/1']);
  assert.deepEqual(h.sleeps, []);
});

test('un errore che non e\' un rate limit risale invariato, senza attese', () => {
  const original = ghError('gh: Not Found (HTTP 404)');
  const { exec, calls } = fakeExec({ responses: [original] });
  const h = harness();
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), (error) => error === original);
  assert.deepEqual(calls, ['gh api x']);
  assert.deepEqual(h.sleeps, []);
});

test('reset entro 15 min: attende fino al reset + jitter e riprova UNA volta', () => {
  const { exec, calls } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), 'body'],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 300 },
  });
  const h = harness({ random: () => 0.5, jitterMaxMs: 10_000 });
  assert.equal(ghWithRateLimitRetry(['api', 'repos/o/r/pulls/1'], { ...h.options, exec }), 'body');
  assert.deepEqual(calls, ['gh api repos/o/r/pulls/1', 'gh api rate_limit', 'gh api repos/o/r/pulls/1']);
  assert.deepEqual(h.sleeps, [300_000 + 6_000], 'attesa = reset - adesso + jitter (2 s + 0,5·8 s)');
  assert.equal(h.options.budget.waits, 0);
  assert.match(h.logs.join('\n'), /::warning title=GitHub API rate limit::test-gate: .*reset 2026-09-25T07:05:00Z.*riprovo una volta/);
});

test('bucket gia\' ricaricato (remaining > 0): solo il jitter, non la finestra successiva', () => {
  const { exec } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), 'ok'],
    bucket: { limit: 1000, remaining: 998, reset: NOW_S + 3500 },
  });
  const h = harness({ random: () => 0, jitterMaxMs: 20_000 });
  assert.equal(ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), 'ok');
  assert.deepEqual(h.sleeps, [2_000]);
});

test('reset oltre 15 min: fail-closed con ::error:: che nomina rate limit e reset', () => {
  const { exec, calls } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR)],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 40 * 60 },
  });
  const h = harness();
  assert.throws(
    () => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }),
    (error) => error instanceof GitHubRateLimitError && error.resetAt === NOW_S + 2400 && error.resource === 'core',
  );
  assert.deepEqual(h.sleeps, [], 'nessun sonno oltre il tetto');
  assert.equal(calls.length, 2, 'nessun retry');
  const annotation = h.logs.find((line) => line.startsWith('::error title=GitHub API rate limit::'));
  assert.ok(annotation, h.logs.join('\n'));
  assert.match(annotation, /API rate limit exceeded/);
  assert.match(annotation, /reset 2026-09-25T07:40:00Z \(fra 40 min\)/);
  assert.deepEqual(parseRateLimitMarker(annotation), { resource: 'core', resetAt: NOW_S + 2400 });
  assert.equal(annotation.includes('\n'), false, 'un workflow command sta su una riga');
});

test('reset illeggibile: fail-closed senza inventare un\'attesa', () => {
  const { exec } = fakeExec({ responses: [ghError(RATE_LIMIT_STDERR)], rateLimitError: true });
  const h = harness();
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), GitHubRateLimitError);
  assert.deepEqual(h.sleeps, []);
  assert.match(h.logs.join('\n'), /reset non leggibile.*\[gh-rate-limit resource=core reset=0\]/);
});

test('ancora 403 dopo l\'attesa: un solo retry, poi fail-closed', () => {
  const { exec, calls } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), ghError(RATE_LIMIT_STDERR)],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 60 },
  });
  const h = harness();
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), GitHubRateLimitError);
  assert.equal(calls.filter((call) => call === 'gh api x').length, 2);
  assert.equal(h.sleeps.length, 1);
});

test('un solo sonno per processo: la seconda lettura limitata fallisce subito', () => {
  const budget = { waits: 1 };
  const first = fakeExec({ responses: [ghError(RATE_LIMIT_STDERR), 'ok'], bucket: { remaining: 0, reset: NOW_S + 60 } });
  const h = harness({ budget });
  assert.equal(ghWithRateLimitRetry(['api', 'a'], { ...h.options, exec: first.exec }), 'ok');
  const second = fakeExec({ responses: [ghError(RATE_LIMIT_STDERR)], bucket: { remaining: 0, reset: NOW_S + 60 } });
  assert.throws(() => ghWithRateLimitRetry(['api', 'b'], { ...h.options, exec: second.exec }), GitHubRateLimitError);
  assert.equal(h.sleeps.length, 1);
  assert.match(h.logs.at(-1), /attesa fino al reset gia' spesa/);
});

test('maxWaitMs del chiamante stringe il tetto (es. scadenza di un gate)', () => {
  const { exec } = fakeExec({ responses: [ghError(RATE_LIMIT_STDERR)], bucket: { remaining: 0, reset: NOW_S + 120 } });
  const h = harness({ maxWaitMs: 60_000 });
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), GitHubRateLimitError);
  assert.deepEqual(h.sleeps, []);
  assert.equal(RATE_LIMIT_MAX_WAIT_MS, 15 * 60 * 1000);
});

// ── 1b. opzioni dei gate (2026-12-05): 3 min, secondario, fail-open ────────

const SECONDARY_STDERR = 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)';

test('gate: il tetto e\' 3 min e include secondario e 429', () => {
  assert.equal(GATE_RATE_LIMIT_MAX_WAIT_MS, 3 * 60 * 1000);
  assert.deepEqual({ ...GATE_RATE_LIMIT_OPTIONS }, { maxWaitMs: 180_000, includeSecondary: true, failOpen: true });
  assert.equal(isSecondaryRateLimitError(SECONDARY_STDERR), true);
  assert.equal(isSecondaryRateLimitError('gh: Too Many Requests (HTTP 429)'), true);
  assert.equal(isSecondaryRateLimitError(RATE_LIMIT_STDERR), false);
  assert.equal(isSecondaryRateLimitError('gh: Not Found (HTTP 404)'), false);
});

test('gate: reset fra 2 min → attesa breve e retry (il runner non resta fermo 15 min)', () => {
  const { exec, calls } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), 'body'],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 120 },
  });
  const h = harness({ ...GATE_RATE_LIMIT_OPTIONS });
  assert.equal(ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), 'body');
  assert.deepEqual(h.sleeps, [120_000]);
  assert.equal(calls.filter((call) => call === 'gh api x').length, 2);
});

test('gate: reset fra 5 min → nessuna attesa, warning (non error) e GitHubRateLimitError', () => {
  const { exec } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR)],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 300 },
  });
  const h = harness({ ...GATE_RATE_LIMIT_OPTIONS });
  assert.throws(
    () => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }),
    (error) => error instanceof GitHubRateLimitError && error.resetAt === NOW_S + 300 && error.kind === 'primary',
  );
  assert.deepEqual(h.sleeps, []);
  assert.ok(h.logs.some((line) => line.startsWith('::warning title=GitHub API rate limit::')), h.logs.join('\n'));
  assert.ok(!h.logs.some((line) => line.startsWith('::error')), 'nessun ::error:: in uno step che chiude verde');
});

test('gate: limite secondario → una sola attesa fissa e un retry', () => {
  const { exec, calls } = fakeExec({ responses: [ghError(SECONDARY_STDERR), 'ok'] });
  const h = harness({ ...GATE_RATE_LIMIT_OPTIONS });
  assert.equal(ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), 'ok');
  assert.deepEqual(h.sleeps, [SECONDARY_RATE_LIMIT_WAIT_MS]);
  assert.ok(!calls.includes('gh api rate_limit'), 'il secondario non ha un reset da leggere');
});

test('gate: secondario ancora attivo dopo l\'attesa → GitHubRateLimitError secondary', () => {
  const { exec } = fakeExec({ responses: [ghError(SECONDARY_STDERR), ghError('gh: Too Many Requests (HTTP 429)')] });
  const h = harness({ ...GATE_RATE_LIMIT_OPTIONS });
  assert.throws(
    () => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }),
    (error) => error instanceof GitHubRateLimitError && error.kind === 'secondary' && error.resetAt === 0,
  );
  assert.equal(h.sleeps.length, 1);
});

test('senza le opzioni dei gate il secondario resta un errore normale', () => {
  const original = ghError(SECONDARY_STDERR);
  const { exec } = fakeExec({ responses: [original] });
  const h = harness();
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }), (error) => error === original);
  assert.deepEqual(h.sleeps, []);
});

test('reportGateFailOpen: warning, summary e output fail_open=true', () => {
  const writes = [];
  const logs = [];
  const error = new GitHubRateLimitError('x', { resource: 'core', resetAt: NOW_S + 1320 });
  const line = reportGateFailOpen({
    gate: 'review-gate',
    subject: 'review non verificata',
    error,
    detail: 'review della PR non lette',
    env: { GITHUB_OUTPUT: '/out', GITHUB_STEP_SUMMARY: '/summary' },
    append: (file, text) => writes.push([file, text]),
    log: (entry) => logs.push(entry),
  });
  assert.match(line, new RegExp(`review non verificata: ${GATE_FAIL_OPEN_REASON}`));
  assert.equal(GATE_FAIL_OPEN_REASON, 'quota API esaurita, fail-open per scelta del proprietario');
  assert.match(logs[0], /^::warning title=review-gate: fail-open per quota API::review non verificata: quota API esaurita, fail-open per scelta del proprietario/);
  assert.deepEqual(parseRateLimitMarker(logs[0]), { resource: 'core', resetAt: NOW_S + 1320 });
  assert.deepEqual(writes.find(([file]) => file === '/out'), ['/out', 'fail_open=true\n']);
  const summary = writes.find(([file]) => file === '/summary')?.[1] || '';
  assert.match(summary, /### review-gate: fail-open/);
  assert.match(summary, /reset 2026-09-25T07:22:00Z/);
});

test('gate: 403 primario, attesa, poi 429 → resta un rate limit (secondary), non un errore qualunque', () => {
  const { exec, calls } = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), ghError('gh: Too Many Requests (HTTP 429)')],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 60 },
  });
  const h = harness({ ...GATE_RATE_LIMIT_OPTIONS });
  assert.throws(
    () => ghWithRateLimitRetry(['api', 'x'], { ...h.options, exec }),
    (error) => error instanceof GitHubRateLimitError && error.kind === 'secondary',
  );
  assert.equal(h.sleeps.length, 1);
  assert.equal(calls.filter((call) => call === 'gh api x').length, 2);
  // Senza le opzioni dei gate il 429 dopo l'attesa risale com'era.
  const plain = fakeExec({
    responses: [ghError(RATE_LIMIT_STDERR), ghError('gh: Too Many Requests (HTTP 429)')],
    bucket: { limit: 1000, remaining: 0, reset: NOW_S + 60 },
  });
  const h2 = harness();
  assert.throws(() => ghWithRateLimitRetry(['api', 'x'], { ...h2.options, exec: plain.exec }),
    (error) => !(error instanceof GitHubRateLimitError));
});

test('reportGateFailOpen: output fail_open non scrivibile → ::error:: ed exit 1, mai verde', () => {
  for (const [env, append] of [
    [{ GITHUB_OUTPUT: '/out' }, (file) => { if (file === '/out') throw new Error('EACCES'); }],
    [{ GITHUB_ACTIONS: 'true' }, () => {}],
  ]) {
    const logs = [];
    const exits = [];
    reportGateFailOpen({
      gate: 'review-gate',
      subject: 'review non verificata',
      env,
      append,
      log: (entry) => logs.push(entry),
      exit: (code) => exits.push(code),
    });
    assert.deepEqual(exits, [1], JSON.stringify(env));
    assert.ok(logs.some((line) => line.startsWith('::error title=review-gate: fail-open non registrabile::')), logs.join('\n'));
  }
  // Fuori da Actions (nessun GITHUB_OUTPUT, nessun GITHUB_ACTIONS) non esce.
  const exits = [];
  reportGateFailOpen({ gate: 'g', subject: 's', env: {}, log: () => {}, exit: (code) => exits.push(code) });
  assert.deepEqual(exits, []);
});

// ── 2. CLI e step di tests.yml ─────────────────────────────────────────────

/**
 * `gh` finto su file: la prima lettura non-`rate_limit` risponde 403 da rate
 * limit se `limited` > 0 (decrementato), poi `body`. `rate_limit` risponde con
 * il bucket di `bucket.json`.
 */
function fakeGhDir({ limited = 1, reset, remaining = 0, body = 'corpo della PR', failStatus = 0 }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gh-rate-limit-'));
  const gh = path.join(dir, 'gh');
  writeFileSync(path.join(dir, 'limited'), String(limited));
  writeFileSync(path.join(dir, 'calls'), '');
  writeFileSync(gh, `#!/usr/bin/env node
const fs = require('node:fs');
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/calls', args.join(' ') + '\\n');
if (args[0] === 'api' && args[1] === 'rate_limit') {
  process.stdout.write(JSON.stringify({ resources: { core: { limit: 1000, remaining: ${remaining}, reset: ${reset} } } }));
  process.exit(0);
}
if (${failStatus} > 0) { process.stderr.write('gh: Not Found (HTTP 404)\\n'); process.exit(${failStatus}); }
const limited = Number(fs.readFileSync(dir + '/limited', 'utf8'));
if (limited > 0) {
  fs.writeFileSync(dir + '/limited', String(limited - 1));
  process.stdout.write('{"message":"API rate limit exceeded for installation.","status":"403"}');
  process.stderr.write(${JSON.stringify(`${RATE_LIMIT_STDERR}\n`)});
  process.exit(1);
}
process.stdout.write(${JSON.stringify(`${body}\n`)});
`);
  chmodSync(gh, 0o755);
  return { dir, gh, calls: () => readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean) };
}

const nowS = () => Math.floor(Date.now() / 1000);
const cliEnv = { ...process.env, GH_RATE_LIMIT_JITTER_MS: '0' };

test('CLI: stdout = solo l\'output di gh; rate limit breve → attesa e retry', () => {
  const fake = fakeGhDir({ limited: 1, reset: nowS() + 1 });
  try {
    const r = spawnSync(process.execPath, [HELPER, '--gh', fake.gh, '--context', 'cli-test', '--', 'api', 'repos/o/r/pulls/1'], { encoding: 'utf8', env: cliEnv });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'corpo della PR\n', 'niente diagnostica su stdout: gli step la redirigono in un file');
    assert.match(r.stderr, /::warning title=GitHub API rate limit::cli-test/);
    assert.deepEqual(fake.calls(), ['api repos/o/r/pulls/1', 'api rate_limit', 'api repos/o/r/pulls/1']);
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
  }
});

test('CLI: reset lontano → exit 1, stdout vuoto, annotation con marker su stderr', () => {
  const reset = nowS() + 3000;
  const fake = fakeGhDir({ limited: 5, reset });
  try {
    const r = spawnSync(process.execPath, [HELPER, '--gh', fake.gh, '--', 'api', 'x'], { encoding: 'utf8', env: cliEnv });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /::error title=GitHub API rate limit::/);
    assert.deepEqual(parseRateLimitMarker(r.stderr), { resource: 'core', resetAt: reset });
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
  }
});

test('CLI: un errore normale di gh conserva exit code e stderr', () => {
  const fake = fakeGhDir({ limited: 0, reset: nowS() + 60, failStatus: 4 });
  try {
    const r = spawnSync(process.execPath, [HELPER, '--gh', fake.gh, '--', 'api', 'x'], { encoding: 'utf8', env: cliEnv });
    assert.equal(r.status, 4);
    assert.match(r.stderr, /Not Found \(HTTP 404\)/);
    assert.doesNotMatch(r.stderr, /rate limit/i);
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
  }
});

test('CLI: argomenti malformati → exit 2 senza chiamare gh', () => {
  const r = spawnSync(process.execPath, [HELPER, 'api', 'x'], { encoding: 'utf8', env: cliEnv });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /uso:/);
});

const TESTS_YML = readFileSync(path.join(ROOT, '.github/workflows/tests.yml'), 'utf8');

function extractRun(stepName) {
  const lines = TESTS_YML.split('\n');
  const start = lines.findIndex((l) => l === `      - name: ${stepName}`);
  assert.notEqual(start, -1, `step non trovato: ${stepName}`);
  const runAt = lines.findIndex((l, i) => i > start && l === '        run: |');
  const body = [];
  for (let i = runAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') { body.push(''); continue; }
    if (!l.startsWith('          ')) break;
    body.push(l.slice(10));
  }
  return body.join('\n');
}

const REVIEW_INPUT_RUN = extractRun('Resolve review input revision (zero-Claude)');

function runReviewInputStep({ fake, withTrustedHelper }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'review-input-step-'));
  try {
    const output = path.join(dir, 'output');
    const bodyFile = path.join(dir, 'review-body.txt');
    writeFileSync(output, '');
    const env = {
      ...cliEnv,
      GH_TOKEN: 'x',
      GITHUB_REPOSITORY: 'nanakokyobashi-rgb/frontaliere-articles',
      PR_NUMBER: '1234',
      BODY_FILE: bodyFile,
      TRUSTED_GH_BIN: fake.gh,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: dir,
    };
    if (withTrustedHelper) {
      // Stessa forma del bootstrap: il gate e i suoi moduli sotto
      // $RUNNER_TEMP/review-gate-main, con il path esportato in GITHUB_ENV.
      const gateDir = path.join(dir, 'review-gate-main/scripts/ci');
      mkdirSync(path.join(gateDir, 'lib'), { recursive: true });
      copyFileSync(HELPER, path.join(gateDir, 'lib/gh-rate-limit.mjs'));
      env.REVIEW_GATE_MAIN_MODULE = path.join(gateDir, 'review-gate.mjs');
    }
    const script = path.join(dir, 'step.sh');
    writeFileSync(script, REVIEW_INPUT_RUN);
    const r = spawnSync('bash', [script], { encoding: 'utf8', env });
    return { ...r, output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('tests.yml — «Resolve review input revision» attende un reset vicino con l\'helper trusted', () => {
  const fake = fakeGhDir({ limited: 1, reset: nowS() + 1, body: 'corpo della PR' });
  try {
    const r = runReviewInputStep({ fake, withTrustedHelper: true });
    assert.equal(r.status, 0, r.stderr);
    const expected = `body:${createHash('sha256').update('corpo della PR\n').digest('hex')}`;
    assert.match(r.output, new RegExp(`^review_revision=${expected}$`, 'm'));
    assert.deepEqual(fake.calls().filter((c) => c.startsWith('api repos/')).length, 2, 'un retry dopo il reset');
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
  }
});

test('tests.yml — reset lontano: rosso che nomina il rate limit, niente revisione', () => {
  const fake = fakeGhDir({ limited: 5, reset: nowS() + 3000 });
  try {
    const r = runReviewInputStep({ fake, withTrustedHelper: true });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /::error title=GitHub API rate limit::Resolve review input revision/);
    assert.match(r.stdout, /::error::PR body illeggibile/);
    assert.doesNotMatch(r.output, /review_revision=/);
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
  }
});

test('tests.yml — senza l\'helper trusted di main la lettura resta quella diretta, col gh pinnato', () => {
  const ok = fakeGhDir({ limited: 0, reset: nowS() + 60 });
  const limited = fakeGhDir({ limited: 1, reset: nowS() + 1 });
  try {
    const good = runReviewInputStep({ fake: ok, withTrustedHelper: false });
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.output, /^review_revision=body:[0-9a-f]{64}$/m);
    assert.deepEqual(ok.calls(), [`api repos/nanakokyobashi-rgb/frontaliere-articles/pulls/1234 --jq ${extractJq()}`]);
    // Nessun codice del checkout della PR: senza il modulo trusted non c'e'
    // retry, e il rosso resta quello di prima.
    const red = runReviewInputStep({ fake: limited, withTrustedHelper: false });
    assert.equal(red.status, 1);
    assert.match(red.stdout, /PR body illeggibile/);
  } finally {
    rmSync(ok.dir, { recursive: true, force: true });
    rmSync(limited.dir, { recursive: true, force: true });
  }
});

function extractJq() {
  const match = REVIEW_INPUT_RUN.match(/--jq '([^']+)'/);
  assert.ok(match, 'jq del body non trovato');
  return match[1];
}

test('tests.yml — l\'helper viene dal bootstrap trusted, mai dal checkout della PR', () => {
  assert.match(REVIEW_INPUT_RUN, /rate_limit_helper="\$\(dirname "\$\{REVIEW_GATE_MAIN_MODULE:-[^"]+\}"\)\/lib\/gh-rate-limit\.mjs"/);
  assert.doesNotMatch(REVIEW_INPUT_RUN, /node scripts\/ci\/lib\/gh-rate-limit\.mjs/);
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci/review-gate-bootstrap-manifest.json'), 'utf8'));
  assert.ok(manifest.modules.includes('scripts/ci/lib/gh-rate-limit.mjs'));
  const bootstrapAt = TESTS_YML.indexOf('- name: Bootstrap trusted review gate from main');
  const stepAt = TESTS_YML.indexOf('- name: Resolve review input revision (zero-Claude)');
  assert.ok(bootstrapAt > 0 && stepAt > bootstrapAt, 'lo step deve seguire il bootstrap');
});

// ── 3. i gate con un gh che risponde 403 ────────────────────────────────────

function binWithGh(source) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gate-rate-limit-'));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), source);
  chmodSync(path.join(bin, 'gh'), 0o755);
  return { dir, bin };
}

const limitedGh = (reset, { allow = [] } = {}) => `#!/usr/bin/env node
const args = process.argv.slice(2).join(' ');
if (args === 'api rate_limit') {
  process.stdout.write(JSON.stringify({ resources: { core: { limit: 1000, remaining: 0, reset: ${reset} } } }));
  process.exit(0);
}
for (const [needle, out] of ${JSON.stringify(allow)}) {
  if (args.includes(needle)) { process.stdout.write(out); process.exit(0); }
}
process.stderr.write(${JSON.stringify(`${RATE_LIMIT_STDERR}\n`)});
process.exit(1);
`;

/**
 * Esegue `review-gate.mjs` con `gh` finto. `ghSource` e' lo script del `gh`;
 * il gh finto registra ogni chiamata in `calls`.
 */
function runReviewGate(ghSource, { reviewRevision = `body:${'b'.repeat(64)}` } = {}) {
  const { dir, bin } = binWithGh(ghSource);
  const output = path.join(dir, 'output');
  const summary = path.join(dir, 'summary');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/review-gate.mjs')], {
      encoding: 'utf8',
      env: {
        ...cliEnv,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: 'nanakokyobashi-rgb/frontaliere-articles',
        PR_NUMBER: '1234',
        HEAD_SHA: 'a'.repeat(40),
        REVIEW_REVISION: reviewRevision,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GH_FAKE_CALLS: path.join(dir, 'calls'),
      },
    });
    let calls = [];
    try { calls = readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { /* nessuna */ }
    return { ...r, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8'), calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('review-gate: rate limit con reset lontano e niente letto → VERDE fail-open esplicito', () => {
  const reset = nowS() + 3000;
  const r = runReviewGate(limitedGh(reset));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /::warning title=review-gate: fail-open per quota API::review non verificata: quota API esaurita, fail-open per scelta del proprietario/);
  assert.deepEqual(parseRateLimitMarker(r.stdout), { resource: 'core', resetAt: reset });
  assert.match(r.output, /^fail_open=true$/m);
  assert.doesNotMatch(r.output, /failure_kind=/, 'nessun rosso da classificare');
  assert.match(r.summary, /review-gate: fail-open/);
  assert.doesNotMatch(r.stdout + r.stderr, /::error/);
});

/** `gh` finto per il gate: PR e review rispondono, poi tutto il resto e' 403 da rate limit. */
const reviewGateGh = ({ reset, body, reviews, limitReviews = false }) => `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const joined = args.join(' ');
if (process.env.GH_FAKE_CALLS) fs.appendFileSync(process.env.GH_FAKE_CALLS, joined + '\\n');
if (joined === 'api rate_limit') {
  process.stdout.write(JSON.stringify({ resources: { core: { limit: 1000, remaining: 0, reset: ${reset} } } }));
  process.exit(0);
}
const path = args.find((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '--jq') || '';
if (/\\/pulls\\/1234$/.test(path)) {
  process.stdout.write(JSON.stringify({ head: { sha: '${'a'.repeat(40)}' }, body: ${JSON.stringify(body)} }));
  process.exit(0);
}
if (/\\/pulls\\/1234\\/reviews/.test(path) && !${limitReviews}) {
  process.stdout.write(JSON.stringify(${JSON.stringify(reviews)}));
  process.exit(0);
}
process.stderr.write(${JSON.stringify(`${RATE_LIMIT_STDERR}
`)});
process.exit(1);
`;

const PR_BODY = '## Implementato\n- x\n\n## Non implementato (ancora)\n- Nessuno';
const PR_REVISION = `body:${createHash('sha256').update(`${PR_BODY}\n`).digest('hex')}`;
const gateReview = (text, commit = 'a'.repeat(40)) => ({
  id: 7,
  user: { type: 'Bot', login: 'claude[bot]' },
  state: 'COMMENTED',
  commit_id: commit,
  submitted_at: '2026-12-05T15:00:00Z',
  body: `${text}\n<!-- REVIEW_INPUT_REVISION: ${PR_REVISION} -->`,
});

test('review-gate: review letta NON LGTM resta ROSSA anche col bucket esaurito', () => {
  const r = runReviewGate(reviewGateGh({
    reset: nowS() + 3000,
    body: PR_BODY,
    reviews: [gateReview('🔴 Important: engine/x.ts:L3 rompe il contratto')],
  }), { reviewRevision: PR_REVISION });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.output, /fail_open=true/);
  assert.doesNotMatch(r.stdout, /fail-open per scelta del proprietario/);
});

test('review-gate: review senza LGTM (nessun 🔴) resta ROSSA col bucket esaurito', () => {
  const r = runReviewGate(reviewGateGh({
    reset: nowS() + 3000,
    body: PR_BODY,
    reviews: [gateReview('Qualche dubbio, rivedo al prossimo giro.')],
  }), { reviewRevision: PR_REVISION });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.output, /fail_open=true/);
});

test('review-gate: nessuna review del bot resta ROSSA col bucket esaurito', () => {
  const r = runReviewGate(reviewGateGh({ reset: nowS() + 3000, body: PR_BODY, reviews: [] }), { reviewRevision: PR_REVISION });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.output, /fail_open=true/);
});

test('review-gate: review illeggibili per quota → fail-open, una sola lettura di /reviews', () => {
  const r = runReviewGate(reviewGateGh({
    reset: nowS() + 3000, body: PR_BODY, reviews: [], limitReviews: true,
  }), { reviewRevision: PR_REVISION });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.output, /^fail_open=true$/m);
  assert.equal(r.calls.filter((call) => /\/pulls\/1234\/reviews/.test(call)).length, 1, r.calls.join('\n'));
});

test('review-gate: LGTM sulla HEAD → verde con una lettura di /reviews e due di /pulls (snapshot + fence)', () => {
  const r = runReviewGate(reviewGateGh({
    reset: nowS() + 3000,
    body: PR_BODY,
    reviews: [gateReview('Tutto a posto.\n\n## LGTM')],
  }), { reviewRevision: PR_REVISION });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.output, /fail_open=true/, 'un verdetto letto non e\' un fail-open');
  assert.equal(r.calls.filter((call) => /\/pulls\/1234\/reviews/.test(call)).length, 1, r.calls.join('\n'));
  assert.equal(r.calls.filter((call) => /\/pulls\/1234$/.test(call)).length, 2, r.calls.join('\n'));
});

test('generator-ci-gate: file della PR illeggibili per rate limit → verde fail-open che lo dice', () => {
  const reset = nowS() + 3000;
  const { dir, bin } = binWithGh(limitedGh(reset));
  const output = path.join(dir, 'output');
  writeFileSync(output, '');
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/generator-ci-gate.mjs')], {
      encoding: 'utf8',
      env: {
        ...cliEnv,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: 'nanakokyobashi-rgb/frontaliere-articles',
        PR_NUMBER: '1234',
        HEAD_SHA: 'a'.repeat(40),
        GITHUB_OUTPUT: output,
      },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /fail-open per scelta del proprietario.*file della PR illeggibili per rate limit del token/);
    assert.deepEqual(parseRateLimitMarker(r.stdout), { resource: 'core', resetAt: reset });
    assert.match(readFileSync(output, 'utf8'), /^fail_open=true$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generator-ci-gate: l\'attesa sui file consuma la stessa scadenza del gate', () => {
  // Reset fra 5 minuti: entro i 15 dell'helper, ma oltre il tetto di 1 minuto
  // del gate. Prima la scadenza partiva DOPO la lettura dei file e l'attesa si
  // sommava al tetto; ora il gate esce subito, rosso e con la causa.
  const reset = nowS() + 300;
  const { dir, bin } = binWithGh(limitedGh(reset));
  try {
    const started = Date.now();
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/generator-ci-gate.mjs')], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...cliEnv,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: 'nanakokyobashi-rgb/frontaliere-articles',
        PR_NUMBER: '1234',
        HEAD_SHA: 'a'.repeat(40),
        GENERATOR_CI_GATE_TIMEOUT_MS: '60000',
        GITHUB_OUTPUT: path.join(dir, 'output'),
      },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(Date.now() - started < 15_000, 'nessuna attesa oltre la scadenza del gate');
    assert.match(r.stdout, /fail-open per scelta del proprietario.*file della PR illeggibili per rate limit del token/);
    assert.match(r.stderr, /oltre l'attesa massima di 1 min/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generator-ci-gate: check-run illeggibili per rate limit → verde fail-open subito, non «non ha concluso»', () => {
  const { dir, bin } = binWithGh(limitedGh(nowS() + 3000, { allow: [['/pulls/1234/files', 'generator/changed.mjs\n']] }));
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/generator-ci-gate.mjs')], {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...cliEnv,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: 'nanakokyobashi-rgb/frontaliere-articles',
        PR_NUMBER: '1234',
        HEAD_SHA: 'a'.repeat(40),
        GITHUB_OUTPUT: path.join(dir, 'output'),
      },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /fail-open per scelta del proprietario.*illeggibili per rate limit del token/);
    assert.doesNotMatch(r.stdout, /non ha concluso entro/);
    assert.match(readFileSync(path.join(dir, 'output'), 'utf8'), /^fail_open=true$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generator-ci-gate: polling a 60 s con backoff, stessa scadenza, ≤17 letture in 30 min', () => {
  assert.equal(POLL_BASE_MS, 60_000);
  assert.deepEqual([0, 1, 2, 3, 10].map((attempt) => pollDelayMs(attempt)), [60_000, 90_000, 120_000, 120_000, POLL_MAX_MS]);
  // L'ultima attesa e' tagliata sulla scadenza: la lettura finale cade sul tetto.
  assert.equal(pollDelayMs(5, { nowMs: 1_000, deadlineMs: 31_000 }), 30_000);
  assert.equal(pollDelayMs(0, { nowMs: 5_000, deadlineMs: 5_000 }), 0);
  const timeout = 30 * 60 * 1000;
  let t = 0;
  let reads = 1;
  for (let attempt = 0; t < timeout; attempt += 1) {
    t += pollDelayMs(attempt, { nowMs: t, deadlineMs: timeout });
    reads += 1;
  }
  assert.equal(t, timeout, 'l\'ultima lettura avviene esattamente alla scadenza');
  assert.ok(reads <= 17, `letture nel tetto: ${reads} (prima: 91 a 20 s)`);
});
