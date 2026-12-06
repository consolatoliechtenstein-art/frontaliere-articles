import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createRunDeadline, DEFAULT_SOFT_WALL_MS, parseWallMs, priorJobElapsedMs } from '../scripts/lib/run-deadline.mjs';

const MIN = 60_000;
const HARD_MS = 2340 * 1000; // GENERATE_HARD_KILL_S 2400 - 60 s
const SOFT_MS = DEFAULT_SOFT_WALL_MS; // 15 min

function clock(startMs = 1_000_000) {
  const state = { t: startMs };
  return { start: startMs, now: () => state.t, advance: (ms) => { state.t += ms; } };
}

function make(overrides = {}) {
  const c = clock();
  const deadline = createRunDeadline({ startMs: c.start, hardMs: HARD_MS, softMs: SOFT_MS, now: c.now, ...overrides });
  return { c, deadline };
}

/**
 * Il ciclo dei tentativi di create-article in miniatura: prima di ogni NUOVO
 * tentativo (altro topic o rigenerazione) si chiede alla scadenza se puo'
 * aprirsi; ogni tentativo dura `durationMs` e produce o meno una bozza VERIFICATA
 * (gate deterministici e fact-check LLM). Una bozza verificata e poi scartata
 * (`discarded`) azzera la convergenza, come fa create-article all'apertura del
 * topic successivo.
 */
function runAttempts({ deadline, c }, attempts) {
  const started = [];
  for (const [index, attempt] of attempts.entries()) {
    if (deadline.newAttemptBlocked()) return { started, stoppedBefore: index };
    started.push(index);
    c.advance(attempt.durationMs);
    if (attempt.passesGates) deadline.markConverging();
    if (attempt.discarded) deadline.clearConverging();
  }
  return { started, stoppedBefore: null };
}

test('default: morbida 900000 ms, letta da env solo se intera e positiva', () => {
  assert.equal(DEFAULT_SOFT_WALL_MS, 900_000);
  assert.equal(parseWallMs(undefined, 5), 5);
  assert.equal(parseWallMs('', 5), 5);
  assert.equal(parseWallMs('abc', 5), 5);
  assert.equal(parseWallMs('-3', 5), 5);
  assert.equal(parseWallMs('900000', 5), 900000);
});

test('run non convergente: la morbida impedisce un nuovo tentativo e dichiara `soft`', () => {
  const run = make();
  const out = runAttempts(run, [
    { durationMs: 8 * MIN, passesGates: false },
    { durationMs: 8 * MIN, passesGates: false }, // parte a 8 min, finisce a 16 min > 15
    { durationMs: 8 * MIN, passesGates: false },
  ]);
  assert.deepEqual(out.started, [0, 1]);
  assert.equal(out.stoppedBefore, 2);
  assert.equal(run.deadline.applied, 'soft');
  assert.equal(run.deadline.converging, false);
  assert.deepEqual(run.deadline.snapshot(), {
    softWallMs: SOFT_MS, hardWallMs: HARD_MS, draftPassedGates: false, deadlineApplied: 'soft',
  });
});

test('run convergente: nessun taglio prima della dura, poi `hard`', () => {
  const run = make();
  const out = runAttempts(run, [
    { durationMs: 10 * MIN, passesGates: true }, // bozza verificata (gate e fact-check) a 10 min
    { durationMs: 14 * MIN, passesGates: true }, // 24 min: oltre la morbida
    { durationMs: 14 * MIN, passesGates: true }, // 38 min: sotto la dura (39 min)
    { durationMs: 5 * MIN, passesGates: true },  // 43 min
    { durationMs: 1 * MIN, passesGates: true },
  ]);
  assert.deepEqual(out.started, [0, 1, 2, 3], 'dopo la morbida un run in convergenza continua');
  assert.equal(out.stoppedBefore, 4, 'oltre i 39 min si ferma la dura');
  assert.equal(run.deadline.applied, 'hard');
  assert.equal(run.deadline.snapshot().draftPassedGates, true);
});

test('convergenza raggiunta dopo la morbida non e\' piu\' un taglio se la bozza e\' gia\' in volo', () => {
  const run = make();
  // Il tentativo parte a 12 min (prima della morbida), e' verificato a 18 min.
  run.c.advance(12 * MIN);
  assert.equal(run.deadline.newAttemptBlocked(), false);
  run.c.advance(6 * MIN);
  run.deadline.markConverging();
  assert.equal(run.deadline.newAttemptBlocked(), false, 'traduzione e pubblicazione dopo la morbida restano permesse');
  assert.equal(run.deadline.applied, null);
});

test('F3.A.5: una bozza verificata e poi scartata riarma la morbida (nuovo topic = lavoro non verificato)', () => {
  const run = make();
  const out = runAttempts(run, [
    // verificata a 13 min, poi rigettata per qualita'/immagine a 22 min: scartata
    { durationMs: 22 * MIN, passesGates: true, discarded: true },
    { durationMs: 12 * MIN, passesGates: false }, // il topic successivo NON parte a 22 min
  ]);
  assert.deepEqual(out.started, [0]);
  assert.equal(out.stoppedBefore, 1);
  assert.equal(run.deadline.applied, 'soft');
  assert.equal(run.deadline.converging, false);
});

test('F3.A.5: rigenerazioni dopo fact-check bocciato: la terza (16 min) non parte, il run chiude entro 30 min', () => {
  const run = make();
  // Cicli osservati il 2026-12-05: generazione IT 5-7 min + fact-check 2-3 min = 8-9 min.
  const out = runAttempts(run, [
    { durationMs: 9 * MIN, passesGates: false },
    { durationMs: 9 * MIN, passesGates: false }, // parte a 9 min, finisce a 18
    { durationMs: 9 * MIN, passesGates: false }, // sarebbe partita a 18 min: bloccata
    { durationMs: 9 * MIN, passesGates: false },
  ]);
  assert.deepEqual(out.started, [0, 1]);
  assert.equal(run.deadline.applied, 'soft');
  assert.ok(run.c.now() - run.c.start <= 30 * MIN - 3 * MIN, 'con 3 min di setup del job il run libera la corsia entro 30 min');
});

test('F3.A.5: il caso peggiore senza esito (ultimo ciclo aperto a un secondo dalla morbida) resta sotto 30 min di job', () => {
  const run = make();
  run.c.advance(SOFT_MS - 1000);
  assert.equal(run.deadline.newAttemptBlocked(), false);
  run.c.advance(12 * MIN); // ciclo completo di nuovo topic: 10-13 min osservati
  assert.equal(run.deadline.newAttemptBlocked(), true, 'e al ritorno non ne apre un altro');
  const stepMs = run.c.now() - run.c.start;
  assert.ok(stepMs + 3 * MIN <= 30 * MIN + 1000, `step ${stepMs / MIN} min + 3 min di setup`);
});

test('la dura vale per ogni fase e non dipende dalla convergenza', () => {
  const run = make();
  run.c.advance(HARD_MS - 1);
  assert.equal(run.deadline.hardExceeded(), false);
  run.c.advance(2);
  assert.equal(run.deadline.hardExceeded(), true);
  assert.equal(run.deadline.applied, 'hard');
  // un run non convergente che arriva alla dura senza aver mai controllato la morbida
  const other = make();
  other.c.advance(HARD_MS + 1);
  assert.equal(other.deadline.newAttemptBlocked(), true);
  assert.equal(other.deadline.applied, 'hard');
});

test('SIGTERM cooperativo: ferma ogni fase e si dichiara `sigterm`', () => {
  let stop = false;
  const run = make({ stopRequested: () => stop });
  assert.equal(run.deadline.hardExceeded(), false);
  stop = true;
  assert.equal(run.deadline.hardExceeded(), true);
  assert.equal(run.deadline.applied, 'sigterm');
  assert.equal(run.deadline.newAttemptBlocked(), true);
});

test('la scadenza che ha fermato il run resta la prima dichiarata', () => {
  const run = make();
  run.c.advance(SOFT_MS + 1);
  assert.equal(run.deadline.newAttemptBlocked(), true);
  run.c.advance(HARD_MS);
  assert.equal(run.deadline.hardExceeded(), true);
  assert.equal(run.deadline.applied, 'soft');
});

test('la morbida non supera mai la dura (cap corti: le due coincidono)', () => {
  const c = clock();
  const deadline = createRunDeadline({ startMs: c.start, hardMs: 10 * MIN, softMs: SOFT_MS, now: c.now });
  assert.equal(deadline.softMs, 10 * MIN);
  c.advance(10 * MIN + 1);
  assert.equal(deadline.newAttemptBlocked(), true);
});

test('nazionale: il secondo tentativo coi sibling parte sotto la morbida, non dopo se nessuna bozza e\' passata', () => {
  // Pool nazionale: tentativo 1 sul candidato principale, tentativo 2 sui sibling.
  const early = make();
  const a = runAttempts(early, [
    { durationMs: 10 * MIN, passesGates: false },
    { durationMs: 7 * MIN, passesGates: false }, // sibling, parte a 10 min: ammesso
  ]);
  assert.deepEqual(a.started, [0, 1]);

  const late = make();
  const b = runAttempts(late, [
    { durationMs: 16 * MIN, passesGates: false }, // il primo tentativo consuma la morbida
    { durationMs: 7 * MIN, passesGates: false },  // sibling: non parte
  ]);
  assert.deepEqual(b.started, [0]);
  assert.equal(b.stoppedBefore, 1);
  assert.equal(late.deadline.applied, 'soft');

  const converging = make();
  const c2 = runAttempts(converging, [
    { durationMs: 16 * MIN, passesGates: true },  // una bozza e' verificata e ancora viva
    { durationMs: 7 * MIN, passesGates: false },  // il secondo tentativo coi sibling parte
  ]);
  assert.deepEqual(c2.started, [0, 1]);
});

// Cablaggio minimo: la logica sta nel modulo; qui si controlla che create-article la usi
// per i tentativi nuovi, segni la convergenza solo dopo il fact-check LLM e la riarmi quando
// la bozza e' scartata, e che i default del workflow restino quelli storici (dura invariata).
const SRC = readFileSync(new URL('../scripts/create-article.mjs', import.meta.url), 'utf8');

test('create-article: tentativi nuovi sulla morbida, convergenza dopo il fact-check, report con le due scadenze', () => {
  assert.match(SRC, /RUN_SOFT_WALL_MS = Math\.max\(1, parseWallMs\(process\.env\.CREATE_ARTICLE_SOFT_WALL_MS, DEFAULT_SOFT_WALL_MS\) - priorJobElapsedMs\(\{/);
  assert.equal((SRC.match(/if \(newTopicWallExceeded\(\)\) \{/g) || []).length, 4, 'topic news + non-news cantonale (F4.2) + evergreen + formato lavori (PD-1)');
  assert.equal((SRC.match(/if \(attempt < maxAttempts && newAttemptWallExceeded\(\)\) \{/g) || []).length, 2, 'rigenerazione dopo gate deterministici + dopo fact-check bocciato');
  assert.match(SRC, /if \(attempt < maxAttempts && !newAttemptWallExceeded\(\)\) \{\n\s+console\.error\(`  🔄 Rigenero per fact-check:/);
  // la convergenza si segna UNA volta, dopo il fact-check LLM, e si azzera a ogni bozza/topic nuovo
  assert.equal((SRC.match(/markRunConverging\(\);/g) || []).length, 1);
  assert.match(SRC, /lastFactCheckErrors = null;\n\s+\/\/ F3\.A\.5: la bozza e' VERIFICATA[^\n]*\n(?:\s+\/\/[^\n]*\n)+\s+markRunConverging\(\);\n\s+\} catch \(fcErr\) \{/);
  assert.ok((SRC.match(/RUN_DEADLINE\.clearConverging\(\);/g) || []).length >= 3, 'topic nuovo, headline, rigenerazione');
  assert.match(SRC, /syncDeadlineReport\(\);\n\s+Object\.assign\(RUN_REPORT, extra/);
  assert.match(SRC, /draftPassedGates: false,\n\s+deadlineApplied: null,/);
});

// RV-5: il controllo sta in TESTA al ciclo dei tentativi, non solo davanti a ogni `continue`:
// i rami che riaprono un tentativo senza controllo proprio (contenuto corto, ripetizione,
// coerenza, YMYL...) continuavano a generare fino a `maxAttempts` o al tetto duro.
const LOOP_HEAD_RE = /for \(let attempt = 1; !pendingTranslationDraft && attempt <= maxAttempts; attempt\+\+\) \{\n((?:\s*\/\/[^\n]*\n)+)(\s+if \(attempt > 1\) \{\n[\s\S]*?\n\s{4}\}\n)(\s*\/\/ Cost accounting for the rejection ledger[\s\S]*?RUN_REPORT\.factuality\.attempts \+= 1;)/;

test('ciclo dei tentativi: la morbida si controlla in testa, prima di ogni tentativo dopo il primo', () => {
  const m = LOOP_HEAD_RE.exec(SRC);
  assert.ok(m, 'il controllo comune deve stare subito all\'apertura del for dei tentativi');
  const guard = m[2];
  // solo dopo il primo tentativo (il primo lo copre newTopicWallExceeded all'apertura del topic)
  assert.match(guard, /^\s+if \(attempt > 1\) \{\n\s+RUN_DEADLINE\.clearConverging\(\);\n\s+if \(newAttemptWallExceeded\(\)\) \{/);
  // stesso esito dei controlli puntuali: rifiuto di qualita' dichiarato, non un errore d'infrastruttura
  assert.match(guard, /throw qualityRejectError\(/);
  // il tentativo bloccato non e' aperto: non entra nel conto di `factuality.attempts`
  assert.ok(SRC.indexOf(guard) < SRC.indexOf('RUN_REPORT.factuality.attempts += 1;', SRC.indexOf(guard)));
  assert.equal((SRC.match(/if \(attempt > 1\) \{\n\s+RUN_DEADLINE\.clearConverging\(\);\n\s+if \(newAttemptWallExceeded\(\)\)/g) || []).length, 1);
  // il ciclo non cambia per TRANSLATION_RESUME: con una bozza in attesa il for non entra mai
  assert.match(SRC, /for \(let attempt = 1; !pendingTranslationDraft && attempt <= maxAttempts; attempt\+\+\) \{/);
});

test('ciclo dei tentativi: con la morbida scaduta e contenuto corto al primo tentativo, nessun secondo tentativo', () => {
  const guard = LOOP_HEAD_RE.exec(SRC)[2];
  const run = (expired) => {
    const logs = [];
    const state = { opened: [], attempts: 0 };
    const deadline = { cleared: 0, softMs: SOFT_MS, clearConverging() { this.cleared += 1; } };
    const newAttemptWallExceeded = () => expired();
    const qualityRejectError = (message) => Object.assign(new Error(message), { qualityReject: true });
    const loop = new Function(
      'RUN_DEADLINE', 'newAttemptWallExceeded', 'qualityRejectError', 'console', 'state', 'maxAttempts', 'shortAt',
      `for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        ${guard}
        state.attempts += 1;
        state.opened.push(attempt);
        if (attempt === shortAt) continue; // il ramo del contenuto corto: continue diretto
        break;
      }`,
    );
    let thrown = null;
    try {
      loop(deadline, newAttemptWallExceeded, qualityRejectError, { error: (m) => logs.push(m) }, state, 6, 1);
    } catch (e) {
      thrown = e;
    }
    return { state, thrown, logs, deadline };
  };

  // morbida scaduta dopo il primo tentativo corto: il secondo non si apre, rifiuto di qualita'
  const late = run(() => true);
  assert.deepEqual(late.state.opened, [1]);
  assert.equal(late.state.attempts, 1);
  assert.equal(late.thrown?.qualityReject, true);
  assert.match(late.thrown.message, /Scadenza morbida superata prima del tentativo 2\/6/);
  assert.match(late.logs.join('\n'), /Scadenza morbida \(15min\) superata prima del tentativo 2\/6/);
  assert.equal(late.deadline.cleared, 1, 'la bozza nuova e\' non verificata: convergenza azzerata prima del controllo');

  // morbida non scaduta: la rigenerazione resta permessa, come prima
  const early = run(() => false);
  assert.deepEqual(early.state.opened, [1, 2]);
  assert.equal(early.thrown, null);
});

// ── Morbida di JOB: il tempo dei tentativi precedenti si toglie ────────────────

function withReports(files, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'run-deadline-'));
  try {
    mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function priorElapsed(dir, attempt, nowMs, reportName = 'create-article-run-report-2.json') {
  return priorJobElapsedMs({
    reportFile: path.join(dir, reportName),
    attempt,
    nowMs,
    readDir: (d) => readdirSync(d),
    readText: (f) => readFileSync(f, 'utf8'),
    join: (d, n) => path.join(d, n),
    dirname: (f) => path.dirname(f),
  });
}

const T0 = Date.parse('2026-12-05T10:00:00Z');
const report = (startedAtMs) => JSON.stringify({ startedAt: new Date(startedAtMs).toISOString() });

test('F3.A.5: il secondo tentativo del job parte con la morbida residua, non con una nuova', () => {
  withReports({ 'create-article-run-report-1.json': report(T0) }, (dir) => {
    const now = T0 + 20 * MIN;
    assert.equal(priorElapsed(dir, 2, now), 20 * MIN);
    // il primo ha speso 20 min: la morbida (15) e' gia' passata, il secondo non apre un topic nuovo
    const c = clock(now);
    const spent = priorElapsed(dir, 2, now);
    const deadline = createRunDeadline({ startMs: now, hardMs: HARD_MS, softMs: Math.max(1, SOFT_MS - spent), now: c.now });
    assert.equal(deadline.newAttemptBlocked(), false, 'il tempo parte da 0 e 1 ms non e\' ancora passato');
    c.advance(2);
    assert.equal(deadline.newAttemptBlocked(), true);
    assert.equal(deadline.applied, 'soft');
    assert.equal(deadline.hardMs, HARD_MS, 'la dura resta quella del processo');
  });
});

test('F3.A.5: con tempo residuo il secondo tentativo ne riceve solo il residuo', () => {
  withReports({ 'create-article-run-report-1.json': report(T0) }, (dir) => {
    assert.equal(SOFT_MS - priorElapsed(dir, 2, T0 + 6 * MIN), 9 * MIN);
  });
});

test('F3.A.5: il tempo parte dal report piu\' vecchio e ignora report del tentativo corrente o successivo', () => {
  withReports({
    'create-article-run-report-1.json': report(T0),
    'create-article-run-report-2.json': report(T0 + 10 * MIN),
    'create-article-run-report-3.json': report(T0 + 30 * MIN),
  }, (dir) => {
    assert.equal(priorElapsed(dir, 3, T0 + 31 * MIN, 'create-article-run-report-3.json'), 31 * MIN);
    assert.equal(priorElapsed(dir, 2, T0 + 31 * MIN), 31 * MIN, 'il 2 e il 3 non contano per il 2');
  });
});

test('F3.A.5: primo tentativo, report assenti o illeggibili e date non valide valgono 0', () => {
  withReports({
    'create-article-run-report-1.json': report(T0),
    'create-article-run-report-2.json': '{non json',
    'altro.json': report(T0),
  }, (dir) => {
    assert.equal(priorElapsed(dir, 1, T0 + MIN, 'create-article-run-report-1.json'), 0, 'primo tentativo');
    assert.equal(priorElapsed(dir, undefined, T0 + MIN), 0, 'nessun numero di tentativo');
  });
  withReports({ 'create-article-run-report-1.json': '{"startedAt":"mai"}', 'create-article-run-report-2.json': '{}' }, (dir) => {
    assert.equal(priorElapsed(dir, 3, T0, 'create-article-run-report-3.json'), 0);
  });
  withReports({ 'create-article-run-report-1.json': report(T0 + 5 * MIN) }, (dir) => {
    assert.equal(priorElapsed(dir, 2, T0), 0, 'startedAt nel futuro: orologio non attendibile');
  });
  assert.equal(priorJobElapsedMs({
    reportFile: '/non/esiste/create-article-run-report-2.json',
    attempt: 2,
    readDir: () => { throw new Error('ENOENT'); },
    readText: () => '',
    join: (d, n) => `${d}/${n}`,
    dirname: () => '/non/esiste',
  }), 0, 'cartella assente');
  assert.equal(priorJobElapsedMs({ attempt: 2, readDir: () => [], readText: () => '', join: () => '', dirname: () => '' }), 0, 'senza CREATE_ARTICLE_REPORT_FILE');
});

test('remainingNewAttemptMs: la minore fra morbida e dura, solo la dura in convergenza, zero dopo il blocco o un SIGTERM', () => {
  const run = make();
  assert.equal(run.deadline.remainingNewAttemptMs(), SOFT_MS);
  run.c.advance(SOFT_MS - 90_000);
  assert.equal(run.deadline.remainingNewAttemptMs(), 90_000);
  // Una bozza verificata: la morbida non vale piu', resta la dura.
  run.deadline.markConverging();
  assert.equal(run.deadline.remainingNewAttemptMs(), HARD_MS - (SOFT_MS - 90_000));
  run.deadline.clearConverging();
  run.c.advance(5 * MIN);
  assert.equal(run.deadline.newAttemptBlocked(), true);
  assert.equal(run.deadline.remainingNewAttemptMs(), 0, 'blocco e residuo dicono la stessa cosa');
  let stop = false;
  const stopping = make({ stopRequested: () => stop });
  assert.equal(stopping.deadline.remainingNewAttemptMs(), SOFT_MS);
  stop = true;
  assert.equal(stopping.deadline.remainingNewAttemptMs(), 0);
});
