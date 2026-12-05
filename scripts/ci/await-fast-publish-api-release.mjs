#!/usr/bin/env node
// Attesa FUORI dallo slot di sezione della release API di un fast-publish.
//
// Il finalize di fast-publish-section.yml teneva lo slot `fast-publish-<sezione>`
// (queue: single) per l'intera attesa di publish-api: fino a 90 minuti (ora 25), con la
// coda `publish-api` (queue: max) che il 28/11 contava 40+ run da ~40 minuti
// ciascuna. Uno slot occupato da un'attesa non rende niente ai target della
// stessa sezione che aspettano dietro (stage compresi): e' li' che si
// accumulavano le ore commit -> pagina.
//
// Questo helper gira in un job SENZA concurrency, prima del finalize. Aspetta
// solo la condizione GLOBALE (manifest API e registro edge serviti sul commit
// atteso o su un discendente, nessun flip pendente): non dipende dalla
// sezione, quindi basta una sonda su una sola sezione e un solo runner invece
// di una gamba per sezione. La copertura per-sezione resta verificata dal
// finalize con `wait-fast-publish-api-readiness.mjs`, ora a tetto breve.
//
// Non e' mai bloccante: un timeout NON fallisce il job. Dichiara
// `release_served=false` e `readiness_timeout=true` e lascia che sia il
// finalize, con una sola sonda di un minuto, a decidere e ad accodare la
// recovery esistente (readiness-recovery) senza tenere lo slot.
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reconcile } from '../reconcile-section-pages.mjs';
import { isCommitDescendantOf } from './wait-fast-publish-api-readiness.mjs';

const SHA_RE = /^[a-f0-9]{40}$/u;
const DEFAULT_WAIT_MS = 25 * 60 * 1000;
const DEFAULT_ATTEMPT_BUDGET_MS = 60 * 1000;
const DEFAULT_RETRY_DELAY_MS = 30 * 1000;

function positiveInteger(value, name, fallback) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} deve essere un intero positivo`);
  }
  return parsed;
}

/**
 * Pura: la release e' servita quando manifest API e registro edge coprono il
 * commit atteso (uguale o discendente) e non c'e' un flip edge pendente.
 */
export function apiReleaseServed(report, { expectedCommit, isDescendant = () => false }) {
  const covers = (actual) => actual === expectedCommit || isDescendant(actual, expectedCommit) === true;
  if (report?.skipped) return { served: false, reason: report.skipped };
  if (!covers(report?.apiCommit)) {
    return { served: false, reason: `manifest API non ancora sul commit ${expectedCommit} o su un suo discendente (osservato ${report?.apiCommit ?? 'assente'})` };
  }
  if (!covers(report?.edgeCommit) || report?.pendingEdgeFlip === true) {
    return { served: false, reason: `registro edge non ancora sul commit ${expectedCommit} o su un suo discendente (osservato ${report?.edgeCommit ?? 'assente'})` };
  }
  return { served: true, reason: `release API ${expectedCommit} servita su manifest ed edge` };
}

export async function awaitApiRelease({
  section,
  expectedCommit,
  waitMs = DEFAULT_WAIT_MS,
  attemptBudgetMs = DEFAULT_ATTEMPT_BUDGET_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  reconcileImpl = reconcile,
  isDescendant = isCommitDescendantOf,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = console.log,
} = {}) {
  if (typeof section !== 'string' || !section) throw new Error('section richiede una sezione R2');
  if (!SHA_RE.test(expectedCommit ?? '')) throw new Error('expectedCommit richiede una SHA completa');
  for (const [name, value] of [['waitMs', waitMs], ['attemptBudgetMs', attemptBudgetMs], ['retryDelayMs', retryDelayMs]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} deve essere un intero positivo`);
  }
  const deadline = now() + waitMs;
  let lastReason = 'nessuna osservazione HTTP';
  let attempts = 0;
  while (now() < deadline) {
    attempts += 1;
    try {
      const report = await reconcileImpl({
        sectionIds: [section],
        checkLandingContent: false,
        budgetMs: Math.max(1, Math.min(attemptBudgetMs, deadline - now())),
      });
      const result = apiReleaseServed(report, { expectedCommit, isDescendant });
      if (result.served) {
        log(`::notice::${result.reason} al tentativo ${attempts}`);
        return { served: true, timedOut: false, attempts, reason: result.reason };
      }
      lastReason = result.reason;
    } catch (error) {
      lastReason = error?.message ?? String(error);
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const delayMs = Math.min(retryDelayMs, remaining);
    log(`::notice::release API in attesa fuori slot (${attempts}): ${lastReason}; nuovo controllo tra ${delayMs}ms`);
    await sleepImpl(delayMs);
  }
  return {
    served: false,
    timedOut: true,
    attempts,
    reason: `release API ${expectedCommit} non servita entro ${waitMs}ms: ${lastReason}`,
  };
}

/**
 * La condizione e' globale: una sezione qualunque della matrix finale basta come
 * sonda. Vuota = niente finalize, niente da attendere.
 */
export function probeSection(finalMatrix) {
  const parsed = JSON.parse(finalMatrix || '[]');
  if (!Array.isArray(parsed)) throw new Error('FINAL_MATRIX deve essere un array JSON');
  const sections = [...new Set(parsed.map((target) => target?.section).filter((id) => typeof id === 'string' && id))].sort();
  return sections[0] ?? null;
}

export async function main(env = process.env, { awaitImpl = awaitApiRelease } = {}) {
  const outputFile = env.GITHUB_OUTPUT;
  const write = (line) => { if (outputFile) appendFileSync(outputFile, `${line}\n`); };
  const section = env.SECTION || probeSection(env.FINAL_MATRIX);
  if (!section) {
    console.log('::notice::nessuna sezione finale: niente da attendere fuori slot');
    write('release_served=true');
    write('readiness_timeout=false');
    return { served: true, timedOut: false, attempts: 0, reason: 'nessuna sezione finale' };
  }
  const result = await awaitImpl({
    section,
    expectedCommit: env.EXPECTED_API_COMMIT,
    waitMs: positiveInteger(env.FAST_PUBLISH_API_WAIT_MS, 'FAST_PUBLISH_API_WAIT_MS', DEFAULT_WAIT_MS),
    attemptBudgetMs: positiveInteger(env.FAST_PUBLISH_API_ATTEMPT_BUDGET_MS, 'FAST_PUBLISH_API_ATTEMPT_BUDGET_MS', DEFAULT_ATTEMPT_BUDGET_MS),
    retryDelayMs: positiveInteger(env.FAST_PUBLISH_API_RETRY_DELAY_MS, 'FAST_PUBLISH_API_RETRY_DELAY_MS', DEFAULT_RETRY_DELAY_MS),
  });
  write(`release_served=${result.served}`);
  write(`readiness_timeout=${result.timedOut}`);
  if (result.timedOut) {
    console.log(`::warning::${result.reason}: il finalize fara' una sola sonda breve e accodera' la recovery, senza tenere lo slot`);
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    // Errore di configurazione, non di attesa: il job fallisce in modo visibile.
    console.error(`::error::${error?.message ?? String(error)}`);
    process.exitCode = 1;
  });
}
