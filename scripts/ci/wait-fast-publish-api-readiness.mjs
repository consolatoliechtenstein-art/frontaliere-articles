#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { CDN_BASE, reconcile } from '../reconcile-section-pages.mjs';
import {
  API_HANDOFF_FILE,
  DEFAULT_API_HANDOFF_WAIT_MS,
  apiHandoffEnabledFor,
  apiHandoffTarget,
  buildApiHandoffMarker,
  clearApiHandoff,
  fetchApiHandoff,
  isApiHandoffNonce,
  writeApiHandoff,
} from '../lib/fast-publish-api-handoff.mjs';

const SHA_RE = /^[a-f0-9]{40}$/u;
// Tetto di attesa: oltre 25 minuti l'attesa fallisce con un esito dichiarato
// (`readiness-timeout`) invece di tenere il runner; la recovery accodata dal
// finalize riprende la sezione. Nelle run D-DUR (47522740794) i finalize
// aspettavano 23-59 minuti senza produrre nulla.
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
 * True se `actual` coincide con `expected` o ne e' discendente: publish-api
 * puo' saltare il commit atteso e pubblicare una HEAD successiva che lo
 * contiene, e la release servita copre comunque gli input attesi.
 */
export function isCommitDescendantOf(actual, expected, { cwd = process.cwd() } = {}) {
  if (!SHA_RE.test(actual ?? '') || !SHA_RE.test(expected ?? '')) return false;
  if (actual === expected) return true;
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 });
  for (const sha of [expected, actual]) {
    if (git('cat-file', '-e', `${sha}^{commit}`).status !== 0
      && git('fetch', '--quiet', '--no-tags', 'origin', sha).status !== 0) {
      return false;
    }
  }
  return git('merge-base', '--is-ancestor', expected, actual).status === 0;
}

export function fastPublishReadiness(report, {
  section,
  sections,
  expectedCommit,
  isDescendant = () => false,
}) {
  const covers = (actual) => actual === expectedCommit || isDescendant(actual, expectedCommit) === true;
  const targets = sections ?? (section ? [section] : []);
  if (!Array.isArray(targets) || targets.length === 0 || targets.some((id) => typeof id !== 'string' || !id)) {
    return { ready: false, reason: 'nessuna sezione R2 richiesta per la readiness' };
  }
  if (report?.skipped) return { ready: false, reason: report.skipped };
  if (!covers(report?.apiCommit)) {
    return { ready: false, reason: `manifest API non ancora sul commit ${expectedCommit} o su un suo discendente (osservato ${report?.apiCommit ?? 'assente'})` };
  }
  if (!covers(report?.edgeCommit) || report?.pendingEdgeFlip === true) {
    return { ready: false, reason: `registro edge non ancora sul commit ${expectedCommit} o su un suo discendente (osservato ${report?.edgeCommit ?? 'assente'})` };
  }
  if (targets.every((targetSection) => report?.sectionStatuses?.[targetSection] === 'draft')) {
    return {
      ready: true,
      reason: targets.length === 1
        ? 'sezione draft sulla release verificata'
        : `sezioni draft sulla release verificata (${targets.length})`,
    };
  }

  const retiredTargets = [];
  const liveTargets = [];
  for (const targetSection of targets) {
    const status = report?.sectionStatuses?.[targetSection];
    if (status === 'draft') continue;
    if (status === 'retired') {
      retiredTargets.push(targetSection);
      continue;
    }
    if (status !== 'live') {
      return { ready: false, reason: `stato live della sezione ${targetSection} non verificato (${status ?? 'assente'})` };
    }
    liveTargets.push(targetSection);

    const target = report.sections?.find((entry) => entry.section === targetSection);
    if (!target) return { ready: false, reason: `sitemap della sezione ${targetSection} non verificata` };
    if (target.pageManifest !== 'ok') {
      return { ready: false, reason: `manifest pagine R2 della sezione ${targetSection} non verificato` };
    }
    const missingPages = target.expectedMissingPagePaths?.length ?? 0;
    const missingArticles = (target.missingIds?.length ?? 0) + (target.leftover?.length ?? 0);
    const unknownPages = target.unknown?.length ?? 0;
    if (missingPages || missingArticles || unknownPages || target.dispatch === true) {
      return {
        ready: false,
        reason: `copertura ${targetSection} incompleta (pagine=${missingPages}, articoli=${missingArticles}, unknown=${unknownPages})`,
      };
    }
  }
  if (liveTargets.length === 0 && retiredTargets.length > 0) {
    return {
      ready: true,
      reason: retiredTargets.length === 1
        ? `release API verificata; la superficie ritirata ${retiredTargets[0]} non richiede copertura pagine`
        : `release API verificata; ${retiredTargets.length} superfici ritirate non richiedono copertura pagine`,
    };
  }
  return {
    ready: true,
    reason: retiredTargets.length === 0
      ? (targets.length === 1
        ? `release API e pagine ${targets[0]} verificate`
        : `release API e pagine ${liveTargets.length} sezioni verificate`)
      : `release API e pagine ${liveTargets.length} sezioni live verificate; ${retiredTargets.length} superfici ritirate escluse dalla copertura pagine`,
  };
}

export async function probeFastPublishApiReadiness({
  sections,
  expectedCommit,
  attemptBudgetMs = DEFAULT_ATTEMPT_BUDGET_MS,
  reconcileImpl = reconcile,
  isDescendant = isCommitDescendantOf,
} = {}) {
  const targets = sections ?? [];
  if (!Array.isArray(targets) || targets.length === 0 || targets.some((id) => typeof id !== 'string' || !id)) {
    throw new Error('sections deve contenere almeno una sezione R2');
  }
  if (!SHA_RE.test(expectedCommit ?? '')) throw new Error('expectedCommit richiede una SHA completa');
  if (!Number.isSafeInteger(attemptBudgetMs) || attemptBudgetMs <= 0) {
    throw new Error('attemptBudgetMs deve essere un intero positivo');
  }
  const report = await reconcileImpl({
    sectionIds: targets,
    checkLandingContent: false,
    budgetMs: attemptBudgetMs,
  });
  const result = fastPublishReadiness(report, { sections: targets, expectedCommit, isDescendant });
  return { ready: result.ready, reason: result.reason };
}

export async function waitForFastPublishApiReadiness({
  section,
  sections,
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
  const targets = sections ?? (section ? [section] : []);
  if (!Array.isArray(targets) || targets.length === 0 || targets.some((id) => typeof id !== 'string' || !id)) {
    throw new Error('sections deve contenere almeno una sezione R2');
  }
  if (!SHA_RE.test(expectedCommit ?? '')) throw new Error('expectedCommit richiede una SHA completa');
  for (const [name, value] of [['waitMs', waitMs], ['attemptBudgetMs', attemptBudgetMs], ['retryDelayMs', retryDelayMs]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} deve essere un intero positivo`);
  }

  const deadline = now() + waitMs;
  if (!Number.isFinite(deadline)) throw new Error('deadline della readiness non valida');
  let lastReason = 'nessuna osservazione HTTP';
  let attempt = 0;
  while (now() < deadline) {
    const remainingMs = deadline - now();
    const budgetMs = Math.min(attemptBudgetMs, remainingMs);
    attempt += 1;
    try {
      const report = await reconcileImpl({
        sectionIds: targets,
        checkLandingContent: false,
        budgetMs,
      });
      const result = fastPublishReadiness(report, { sections: targets, expectedCommit, isDescendant });
      if (result.ready) {
        log(`::notice::readiness API Fast Publish verificata al tentativo ${attempt}: ${result.reason}`);
        return { ...result, attempts: attempt, report };
      }
      lastReason = result.reason;
    } catch (error) {
      lastReason = error?.message ?? String(error);
    }
    const remainingAfterAttemptMs = deadline - now();
    if (remainingAfterAttemptMs <= 0) break;
    const delayMs = Math.min(retryDelayMs, remainingAfterAttemptMs);
    log(`::notice::readiness API Fast Publish in attesa (${attempt}): ${lastReason}; nuovo controllo tra ${delayMs}ms`);
    await sleepImpl(delayMs);
  }
  throw new Error(`esito=readiness-timeout: readiness API Fast Publish non verificata entro ${waitMs}ms (sezioni ${targets.join(',')}, atteso ${expectedCommit}): ${lastReason}`);
}

/**
 * Quali sezioni sono indietro rispetto a una release gia' pubblicata. Una sola
 * riconciliazione HTTP per tutte le sezioni: i difetti globali (manifest o
 * registro edge non sul commit, flip pendente) non sono una questione di
 * sezione e fanno fallire il chiamante invece di accodare un fan-out.
 */
export async function sectionsBehindRelease({
  sections,
  expectedCommit,
  attemptBudgetMs = DEFAULT_ATTEMPT_BUDGET_MS,
  reconcileImpl = reconcile,
  isDescendant = isCommitDescendantOf,
} = {}) {
  if (!Array.isArray(sections) || sections.length === 0 || sections.some((id) => typeof id !== 'string' || !id)) {
    throw new Error('sections deve contenere almeno una sezione R2');
  }
  if (!SHA_RE.test(expectedCommit ?? '')) throw new Error('expectedCommit richiede una SHA completa');
  const report = await reconcileImpl({ sectionIds: sections, checkLandingContent: false, budgetMs: attemptBudgetMs });
  const covers = (actual) => actual === expectedCommit || isDescendant(actual, expectedCommit) === true;
  if (report?.skipped) throw new Error(`riconciliazione non eseguibile: ${report.skipped}`);
  if (!covers(report?.apiCommit) || !covers(report?.edgeCommit) || report?.pendingEdgeFlip === true) {
    throw new Error(`release ${expectedCommit} non ancora stabile su manifest/edge (api ${report?.apiCommit ?? 'assente'}, edge ${report?.edgeCommit ?? 'assente'})`);
  }
  const behind = [];
  for (const section of sections) {
    const result = fastPublishReadiness(report, { sections: [section], expectedCommit, isDescendant });
    if (!result.ready) behind.push({ section, reason: result.reason });
  }
  return { expectedCommit, behind: behind.map((entry) => entry.section).sort(), reasons: behind };
}

const R2_ENV = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_S3_ENDPOINT', 'R2_BUCKET'];

/**
 * Contesto della consegna al listener API, oppure `null`: allora l'attesa e'
 * quella di sempre (la verifica sotto slot del finalize con il tetto del suo
 * step, dopo l'attesa fuori slot di await_api_release; poi readiness-timeout e
 * recovery). Serve la sezione nella allowlist `FAST_PUBLISH_API_HANDOFF`, un
 * solo target non di cleanup, le credenziali R2 del finalize e un run che non
 * sia gia' un risveglio `api-handoff-*` (il risveglio aspetta e basta: la
 * release e' gia' stata servita, consegnarlo di nuovo non avrebbe un evento).
 */
export function apiHandoffContext(env = process.env, sections = []) {
  if (!Array.isArray(sections) || sections.length !== 1) return null;
  const [section] = sections;
  if (!apiHandoffEnabledFor(section, env.FAST_PUBLISH_API_HANDOFF)) return null;
  if (R2_ENV.some((name) => !env[name]) || !env.RUNNER_TEMP || !env.GITHUB_OUTPUT) return null;
  let nonce = '';
  if (env.GITHUB_EVENT_PATH) {
    try {
      nonce = String(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))?.inputs?.dispatch_nonce ?? '');
    } catch {
      return null;
    }
  }
  if (isApiHandoffNonce(nonce)) return null;
  let target;
  try {
    target = JSON.parse(env.API_HANDOFF_TARGET || '{}');
  } catch {
    return null;
  }
  if (target?.cleanupInactiveSurface === true) return null;
  return {
    section,
    // Il ramo di restage ha id step `wait_recovered_api` e finalizza la sezione intera.
    target: apiHandoffTarget(target, { rebootstrap: env.GITHUB_ACTION === 'wait_recovered_api' }),
    runId: env.GITHUB_RUN_ID ?? '',
    runnerTemp: env.RUNNER_TEMP,
    outputFile: env.GITHUB_OUTPUT,
  };
}

/**
 * Attesa breve, poi consegna. Dopo aver scritto il marker la release viene
 * riletta una volta: se il manifest API e' gia' sul commit, publish-api puo'
 * aver gia' svegliato il listener prima del marker, quindi il finalize resta
 * e aspetta come sempre. Ogni passo che non si puo' dimostrare (marker
 * precedente illeggibile, PUT non confermato, rilettura fallita) ricade
 * nell'attesa normale per il tempo rimasto.
 */
export async function waitWithApiHandoff({
  context,
  expectedCommit,
  waitMs = DEFAULT_WAIT_MS,
  handoffWaitMs = DEFAULT_API_HANDOFF_WAIT_MS,
  attemptBudgetMs = DEFAULT_ATTEMPT_BUDGET_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  reconcileImpl = reconcile,
  isDescendant = isCommitDescendantOf,
  fetchHandoffImpl = (section) => fetchApiHandoff(section, { cdnBase: CDN_BASE }),
  writeHandoffImpl = (marker) => writeApiHandoff(marker, { tmpDir: context.runnerTemp }),
  clearHandoffImpl = (section) => clearApiHandoff(section),
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = console.log,
} = {}) {
  const { section } = context;
  const startedAt = now();
  const wait = (ms) => waitForFastPublishApiReadiness({
    sections: [section], expectedCommit, waitMs: ms, attemptBudgetMs, retryDelayMs,
    reconcileImpl, isDescendant, sleepImpl, now, log,
  });
  const waitRemaining = (why) => {
    const remaining = waitMs - (now() - startedAt);
    log(`::notice::consegna API di ${section} non applicata (${why}): attesa normale per ${Math.max(remaining, 0)}ms`);
    if (remaining <= 0) {
      throw new Error(`esito=readiness-timeout: readiness API Fast Publish non verificata entro ${waitMs}ms (sezioni ${section}, atteso ${expectedCommit}): ${why}`);
    }
    return wait(remaining);
  };
  try {
    return await wait(Math.min(handoffWaitMs, waitMs));
  } catch (error) {
    if (!/esito=readiness-timeout/u.test(error?.message ?? '')) throw error;
  }
  const previous = await fetchHandoffImpl(section);
  if (previous?.state !== 'ok' && previous?.state !== 'absent') {
    return waitRemaining(`marker precedente non verificabile: ${previous?.reason ?? 'stato sconosciuto'}`);
  }
  const marker = buildApiHandoffMarker({
    section,
    apiCommit: expectedCommit,
    runId: context.runId,
    target: context.target,
    previous: previous.state === 'ok' ? previous.doc : null,
    now: now(),
    isDescendant,
  });
  if (!writeHandoffImpl(marker)) return waitRemaining('marker non confermato su R2');
  let apiCommit = null;
  try {
    const report = await reconcileImpl({ sectionIds: [section], checkLandingContent: false, budgetMs: attemptBudgetMs });
    apiCommit = report?.apiCommit ?? null;
  } catch (error) {
    if (previous.state === 'absent') clearHandoffImpl(section);
    return waitRemaining(`rilettura della release fallita: ${error?.message ?? error}`);
  }
  if (apiCommit === expectedCommit || isDescendant(apiCommit, expectedCommit) === true) {
    // Il marker unito a una consegna precedente resta: copre ancora quel target.
    if (previous.state === 'absent') clearHandoffImpl(section);
    return waitRemaining(`manifest API gia' su ${apiCommit}`);
  }
  writeFileSync(path.join(context.runnerTemp, API_HANDOFF_FILE), `${JSON.stringify({ section, apiCommit: marker.apiCommit, runId: context.runId })}\n`);
  appendFileSync(context.outputFile, 'api_handoff=true\n');
  log(`::notice::finalize di ${section} consegnato al listener API: release ${marker.apiCommit} non ancora servita (manifest ${apiCommit ?? 'assente'}); slot liberato`);
  return { ready: false, handoff: true, marker };
}

/** Il finalize dichiara il timeout alla pipeline: chi lo riprende lo legge qui. */
export function markReadinessTimeout(error, outputFile = process.env.GITHUB_OUTPUT) {
  if (!/esito=readiness-timeout/u.test(error?.message ?? '') || !outputFile) return false;
  appendFileSync(outputFile, 'readiness_timeout=true\n');
  return true;
}

export async function main(env = process.env, argv = process.argv.slice(2), {
  waitImpl = waitForFastPublishApiReadiness,
  handoffImpl = waitWithApiHandoff,
} = {}) {
  const sections = env.SECTIONS_JSON ? JSON.parse(env.SECTIONS_JSON) : [env.SECTION].filter(Boolean);
  const expectedCommit = env.EXPECTED_API_COMMIT;
  if (argv.includes('--probe-once')) {
    const result = await probeFastPublishApiReadiness({
      sections,
      expectedCommit,
      attemptBudgetMs: positiveInteger(env.FAST_PUBLISH_API_ATTEMPT_BUDGET_MS, 'FAST_PUBLISH_API_ATTEMPT_BUDGET_MS', DEFAULT_ATTEMPT_BUDGET_MS),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }
  if (argv.includes('--behind')) {
    const result = await sectionsBehindRelease({
      sections,
      expectedCommit,
      attemptBudgetMs: positiveInteger(env.FAST_PUBLISH_API_ATTEMPT_BUDGET_MS, 'FAST_PUBLISH_API_ATTEMPT_BUDGET_MS', DEFAULT_ATTEMPT_BUDGET_MS),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result;
  }
  const timing = {
    waitMs: positiveInteger(env.FAST_PUBLISH_API_WAIT_MS, 'FAST_PUBLISH_API_WAIT_MS', DEFAULT_WAIT_MS),
    attemptBudgetMs: positiveInteger(env.FAST_PUBLISH_API_ATTEMPT_BUDGET_MS, 'FAST_PUBLISH_API_ATTEMPT_BUDGET_MS', DEFAULT_ATTEMPT_BUDGET_MS),
    retryDelayMs: positiveInteger(env.FAST_PUBLISH_API_RETRY_DELAY_MS, 'FAST_PUBLISH_API_RETRY_DELAY_MS', DEFAULT_RETRY_DELAY_MS),
  };
  const handoff = apiHandoffContext(env, sections);
  try {
    if (handoff) {
      return await handoffImpl({
        context: handoff,
        expectedCommit,
        handoffWaitMs: positiveInteger(env.FAST_PUBLISH_API_HANDOFF_WAIT_MS, 'FAST_PUBLISH_API_HANDOFF_WAIT_MS', DEFAULT_API_HANDOFF_WAIT_MS),
        ...timing,
      });
    }
    return await waitImpl({ sections, expectedCommit, ...timing });
  } catch (error) {
    markReadinessTimeout(error, env.GITHUB_OUTPUT);
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(`::error::${error?.message ?? String(error)}`);
    process.exitCode = 1;
  });
}
