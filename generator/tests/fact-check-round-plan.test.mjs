import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CODEX_FACTCHECK_QUEUE_MARGIN_MS,
  CODEX_FACTCHECK_ROUND_MS,
  FACTCHECK_RECOVERY_RESERVE_MS,
  codexFactCheckRoundUnitMs,
  planFactCheckRound,
  planFactCheckRounds,
  remainingFactCheckRounds,
} from '../scripts/lib/fact-check-round-plan.mjs';

// Run 46096712400 (28/11, frontaliere): second fact-check opened with about
// 7 minutes left. The old plan cut it into 3 rounds of ~125 s; Codex needs
// 90-230 s, so every round ended at its deadline ("hard cap 100s") and the
// article was discarded.
const SEVEN_MIN = 420_000;

test('con Codex tra i verificatori una finestra di 7 minuti e un solo giro con tutto il tempo', () => {
  const plan = planFactCheckRounds(SEVEN_MIN, { codexVerifier: true });
  assert.equal(plan.maxPrimaryRounds, 1);
  const remaining = SEVEN_MIN - plan.finalReserveMs;
  const rounds = remainingFactCheckRounds(remaining, plan.maxPrimaryRounds, plan.minRoundMs);
  assert.equal(rounds, 1);
  assert.ok(Math.floor(remaining / rounds) - FACTCHECK_RECOVERY_RESERVE_MS - CODEX_FACTCHECK_QUEUE_MARGIN_MS >= CODEX_FACTCHECK_ROUND_MS, 'il giro deve durare piu\' di un fact-check Codex');
});

test('senza Codex il piano resta quello a giri da 15 s', () => {
  const plan = planFactCheckRounds(SEVEN_MIN, { codexVerifier: false });
  assert.equal(plan.maxPrimaryRounds, 3);
  assert.equal(plan.minRoundMs, 15_000);
});

test('ogni giro con Codex dura almeno la soglia, anche con finestre larghe', () => {
  for (const windowMs of [60_000, 120_000, 300_000, 480_000, 720_000, 1_500_000]) {
    const plan = planFactCheckRounds(windowMs, { codexVerifier: true });
    assert.ok(plan.maxPrimaryRounds >= 1 && plan.maxPrimaryRounds <= 3);
    const usable = windowMs - plan.finalReserveMs;
    if (plan.maxPrimaryRounds > 1) {
      assert.ok(usable / plan.maxPrimaryRounds >= codexFactCheckRoundUnitMs(), `finestra ${windowMs}`);
    }
  }
  assert.equal(planFactCheckRounds(780_000, { codexVerifier: true }).maxPrimaryRounds, 2);
  assert.equal(planFactCheckRounds(1_500_000, { codexVerifier: true }).maxPrimaryRounds, 3);
});

test('finestra vuota o non finita: un giro, nessuna riserva', () => {
  for (const bad of [0, -5, NaN, undefined]) {
    const plan = planFactCheckRounds(bad, { codexVerifier: true });
    assert.equal(plan.maxPrimaryRounds, 1);
    assert.equal(plan.finalReserveMs, 0);
  }
});

// Review: the plan counted 240 s per round but create-article.mjs takes 15 s off
// the round deadline for the independent recovery (and the broker queue waits),
// so Codex got ~225 s or less.
test('l unita di un giro con Codex include riserva di recovery e coda del broker', () => {
  assert.equal(codexFactCheckRoundUnitMs(), CODEX_FACTCHECK_ROUND_MS + FACTCHECK_RECOVERY_RESERVE_MS + CODEX_FACTCHECK_QUEUE_MARGIN_MS);
  assert.ok(codexFactCheckRoundUnitMs() - FACTCHECK_RECOVERY_RESERVE_MS - CODEX_FACTCHECK_QUEUE_MARGIN_MS >= 240_000);
});

test('finestra iniziale da 285 s: un solo giro, e due giri solo se Codex ha 240 s utili in ciascuno', () => {
  const small = planFactCheckRounds(285_000, { codexVerifier: true });
  assert.equal(small.maxPrimaryRounds, 1);
  // 525 s: il vecchio piano contava 2 giri da 240 s (Codex a 225 s, meno la coda).
  const wide = planFactCheckRounds(525_000, { codexVerifier: true });
  assert.equal(wide.maxPrimaryRounds, 1);
  const usable = 525_000 - wide.finalReserveMs;
  assert.ok(usable / 2 - FACTCHECK_RECOVERY_RESERVE_MS - CODEX_FACTCHECK_QUEUE_MARGIN_MS < 240_000, 'due giri non darebbero a Codex 240 s utili');
});

test('piano per giro: Codex nel roster tiene un giro da Codex, senza Codex la regola dei giri brevi', () => {
  const withCodex = planFactCheckRound({ remainingMs: SEVEN_MIN, attempt: 1, codexNeeded: true });
  assert.equal(withCodex.rounds, 1);
  assert.equal(withCodex.roundBudgetMs, SEVEN_MIN);
  const noCodex = planFactCheckRound({ remainingMs: SEVEN_MIN, attempt: 2, codexNeeded: false });
  assert.equal(noCodex.skip, false);
  assert.equal(noCodex.rounds, 2, 'con 2 tentativi rimasti il tempo si divide su 2 giri brevi');
  assert.equal(noCodex.roundBudgetMs, SEVEN_MIN / 2);
});

test('un retry che ha ancora bisogno di Codex ma non ha la sua unita non parte; senza Codex parte', () => {
  assert.equal(planFactCheckRound({ remainingMs: 100_000, attempt: 2, codexNeeded: true }).skip, true);
  assert.equal(planFactCheckRound({ remainingMs: 100_000, attempt: 2, codexNeeded: false }).skip, false);
  assert.equal(planFactCheckRound({ remainingMs: 10_000, attempt: 2, codexNeeded: false }).skip, true);
  assert.equal(planFactCheckRound({ remainingMs: 100_000, attempt: 1, codexNeeded: true }).skip, false, 'il primo giro usa sempre la finestra');
});

test('Codex esce dopo il primo giro con ~7 minuti: il verificatore libero ritenta', () => {
  // Simula il ciclo di llmFactCheck: giro 1 col roster [codex, free]; il guasto
  // del broker apre il circuit breaker, il free resta con un errore transitorio.
  let remaining = SEVEN_MIN - planFactCheckRounds(SEVEN_MIN, { codexVerifier: true }).finalReserveMs;
  const log = [];
  let codexAvailable = true;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const plan = planFactCheckRound({ remainingMs: remaining, attempt, codexNeeded: codexAvailable });
    if (plan.skip) break;
    log.push({ attempt, codexAvailable, budget: plan.roundBudgetMs });
    remaining -= attempt === 1 ? 150_000 : 20_000; // il giro 1 brucia 150 s, poi i retry sono rapidi
    if (attempt === 1) codexAvailable = false;
  }
  assert.ok(log.length >= 2, `serve un secondo giro: ${JSON.stringify(log)}`);
  assert.equal(log[1].codexAvailable, false);
});

test('llmFactCheck ripianifica ogni giro sul roster vivo, non su una fotografia', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'create-article.mjs'), 'utf8');
  const start = src.indexOf('async function llmFactCheck(');
  const body = src.slice(start, src.indexOf('async function _runSingleFactCheck(', start));
  assert.match(body, /if \(codexNeeded !== planBasisCodex\) \{\s*plannedRounds = FACTCHECK_INFRA_RETRIES;/, 'il piano si rifa quando cambia il roster che serve Codex');
  assert.match(body, /for \(let fcAttempt = 1; fcAttempt <= FACTCHECK_INFRA_RETRIES/);
  const loopStart = body.indexOf('for (let fcAttempt');
  const loop = body.slice(loopStart);
  assert.match(loop, /const codexNeeded = verificationModels\.includes\(AI_MODELS\.CODEX_CLI_PRIMARY\)\s*&& isModelAvailable\(AI_MODELS\.CODEX_CLI_PRIMARY\)\s*&& !modelResults\.some/);
  assert.match(loop, /planFactCheckRound\(\{ remainingMs, attempt: fcAttempt, plannedRounds, codexNeeded \}\)/);
  assert.ok(loop.indexOf('const codexNeeded') > loop.indexOf('for (let fcAttempt'), 'il piano e dentro il ciclo');
});

test('i giri pianificati limitano il retry finche il roster non cambia', () => {
  const planned = planFactCheckRound({ remainingMs: 120_000, attempt: 2, plannedRounds: 2, codexNeeded: false });
  assert.equal(planned.rounds, 1);
  assert.equal(planned.roundBudgetMs, 120_000);
  const replanned = planFactCheckRound({ remainingMs: 120_000, attempt: 2, plannedRounds: 3, codexNeeded: false });
  assert.equal(replanned.rounds, 2);
});
