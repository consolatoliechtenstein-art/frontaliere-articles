#!/usr/bin/env node
/**
 * gh-rate-limit.mjs — una lettura `gh` che sopravvive all'esaurimento del
 * bucket REST orario del token (zero-Claude, solo builtin Node).
 *
 * ## Il difetto che chiude
 *
 * Il `GITHUB_TOKEN` di questo repo ha UN bucket REST da 1.000 richieste l'ora,
 * condiviso da tutti i workflow. Il 2026-09-25 fra le 06:58 e le 07:10 UTC il
 * bucket si e' esaurito e i gate delle PR sono diventati rossi con
 * `gh: API rate limit exceeded for installation (HTTP 403)` — «Resolve review
 * input revision», «Generator CI gate», «Require approving Codex review» — su
 * PR che non avevano niente di sbagliato. Alle 07:15 il bucket era di nuovo
 * pieno, ma nessuno rilanciava quei run: i retry esistenti
 * (`github-actions-read-client.mjs`, 3 tentativi entro 5 s) finiscono molto
 * prima del reset.
 *
 * ## La regola
 *
 * Su un 403 «API rate limit exceeded» (il limite PRIMARIO; il secondario non
 * espone un reset leggibile e resta un errore normale) si legge il reset da
 * `gh api rate_limit` — endpoint che NON consuma quota — sulla risorsa del
 * token (`core` per le letture REST del `GITHUB_TOKEN`):
 *
 *   - reset entro `RATE_LIMIT_MAX_WAIT_MS` (15 min): si dorme fino al reset piu'
 *     un jitter e si riprova UNA volta;
 *   - reset piu' lontano, reset illeggibile, attesa gia' spesa in questo
 *     processo, o un secondo 403 dopo l'attesa: fail-closed con un `::error::`
 *     che nomina il rate limit e l'ora del reset, e con il marker macchina
 *     `[gh-rate-limit resource=<r> reset=<epoch>]` che
 *     `review-quota-rescuer.mjs` legge dalle annotation del run per rilanciarlo
 *     DOPO il reset.
 *
 * Un solo sonno per processo (`budget`): un gate che incontra il limite due
 * volte non puo' allungarsi oltre un reset, e un processo che ha gia' atteso
 * non trasforma ogni lettura successiva in un'altra attesa.
 *
 * Il fail-closed non abbassa niente: senza il dato il chiamante esce rosso come
 * prima, ma con la causa scritta e con una via di rientro deterministica.
 *
 * ## Due forme d'uso
 *
 *   import { ghWithRateLimitRetry } from './lib/gh-rate-limit.mjs';
 *   const out = ghWithRateLimitRetry(['api', 'repos/o/r/pulls/1'], { context: 'review-gate' });
 *
 *   node scripts/ci/lib/gh-rate-limit.mjs [--gh <path>] [--resource core] \
 *     [--context <testo>] -- api repos/o/r/pulls/1 --jq .body
 *
 * La CLI scrive su stdout SOLO l'output di `gh` (gli step la redirigono in un
 * file) e mette annotation e diagnostica su stderr. Exit: 0 successo · codice
 * di `gh` su un errore che non e' un rate limit · 1 su rate limit fail-closed.
 *
 * Env: `GH_RATE_LIMIT_MAX_WAIT_MS` (default 15 min), `GH_RATE_LIMIT_JITTER_MS`
 * (jitter massimo, default 20 s; 0 lo spegne).
 *
 * ## I gate delle PR: attesa breve e fail-open (2026-12-05)
 *
 * Il 2026-12-05 alle 15:22Z il bucket si e' esaurito di nuovo e
 * «Require approving Codex review» e «Generator CI gate» sono diventati rossi
 * su #94, #100 e #110 con un reset a 22 minuti. Il proprietario ha scelto la
 * velocita' dell'auto-merge sulla severita' del check: un runner fermo 15
 * minuti costa (la coda e' satura) e un rosso da quota non dice niente sul
 * codice. Per i gate (`review-gate.mjs`, `generator-ci-gate.mjs`) valgono
 * quindi `GATE_RATE_LIMIT_OPTIONS`:
 *
 *   - attesa solo se il reset arriva entro `GATE_RATE_LIMIT_MAX_WAIT_MS` (3 min);
 *   - anche il limite SECONDARIO e il 429 contano come rate limit (attesa fissa
 *     di `SECONDARY_RATE_LIMIT_WAIT_MS`, sempre entro il tetto e il budget);
 *   - l'annotation dell'helper e' un `::warning::`: e' il gate a decidere il
 *     fail-open con `reportGateFailOpen()`, che scrive l'esito nel summary
 *     dello step e l'output `fail_open=true` per i passi a valle.
 *
 * Gli altri chiamanti (`pr-autorebase.mjs`, `check-quota-backoff.mjs`) restano
 * sul default: 15 min, solo il primario, fail-closed.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RATE_LIMIT_MAX_WAIT_MS = 15 * 60 * 1000;
/** Tetto d'attesa dei gate PR: oltre, fail-open (scelta del proprietario, 2026-12-05). */
export const GATE_RATE_LIMIT_MAX_WAIT_MS = 3 * 60 * 1000;
/** Il secondario non espone un reset leggibile da `gh`: GitHub chiede di attendere almeno un minuto. */
export const SECONDARY_RATE_LIMIT_WAIT_MS = 60 * 1000;
/** Opzioni di `ghWithRateLimitRetry` per i gate delle PR. */
export const GATE_RATE_LIMIT_OPTIONS = Object.freeze({
  maxWaitMs: GATE_RATE_LIMIT_MAX_WAIT_MS,
  includeSecondary: true,
  failOpen: true,
});
const DEFAULT_JITTER_MAX_MS = 20_000;
const JITTER_MIN_MS = 2_000;
const MAX_BUFFER = 64 * 1024 * 1024;

const PRIMARY_RATE_LIMIT_RE = /API rate limit (?:already )?exceeded/i;
const SECONDARY_RATE_LIMIT_RE = /secondary rate limit/i;
const TOO_MANY_REQUESTS_RE = /\(HTTP 429\)|\bHTTP 429\b|\b429 Too Many Requests\b/i;
const MARKER_RE = /\[gh-rate-limit resource=([a-z_]+) reset=(\d+)\]/;

/** Budget di attese condiviso dal processo: un solo sonno fino al reset. */
const processBudget = { waits: 1 };

/** Il testo di un errore `gh` e' un 403 da limite PRIMARIO? Pura. */
export function isPrimaryRateLimitError(text) {
  const value = String(text || '');
  return PRIMARY_RATE_LIMIT_RE.test(value) && !SECONDARY_RATE_LIMIT_RE.test(value);
}

/** Il testo di un errore `gh` e' un limite SECONDARIO o un 429? Pura. */
export function isSecondaryRateLimitError(text) {
  const value = String(text || '');
  return SECONDARY_RATE_LIMIT_RE.test(value) || TOO_MANY_REQUESTS_RE.test(value);
}

/** Marker macchina scritto dentro l'annotation del fail-closed. Pura. */
export function rateLimitMarker({ resource = 'core', resetAt = 0 } = {}) {
  const reset = Number.isSafeInteger(resetAt) && resetAt > 0 ? resetAt : 0;
  const name = /^[a-z_]+$/.test(String(resource)) ? String(resource) : 'core';
  return `[gh-rate-limit resource=${name} reset=${reset}]`;
}

/**
 * Legge il marker da un testo (annotation, messaggio d'errore). `resetAt` e' 0
 * quando il reset non era leggibile: il consumer deve allora ricavarlo da solo
 * (il bucket e' orario, quindi un'ora dopo il rosso il reset e' certo). Pura.
 */
export function parseRateLimitMarker(text) {
  const match = String(text || '').match(MARKER_RE);
  if (!match) return null;
  const resetAt = Number(match[2]);
  return { resource: match[1], resetAt: Number.isSafeInteger(resetAt) ? resetAt : 0 };
}

export class GitHubRateLimitError extends Error {
  constructor(message, { resource = 'core', resetAt = 0, kind = 'primary' } = {}) {
    super(message);
    this.name = 'GitHubRateLimitError';
    this.resource = resource;
    this.resetAt = resetAt;
    this.kind = kind;
  }
}

function errorText(error) {
  return [error?.stderr, error?.stdout, error?.message]
    .map((part) => (part == null ? '' : String(part)))
    .join('\n');
}

function isoFromEpoch(epochSec) {
  return Number.isSafeInteger(epochSec) && epochSec > 0
    ? new Date(epochSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    : 'sconosciuto';
}

/** Sonno sincrono: i chiamanti (gate a exit code) sono sincroni. */
export function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

/**
 * Stato del bucket da `gh api rate_limit`, che non consuma quota. `null` quando
 * la risposta non e' leggibile: il chiamante non inventa un reset.
 */
export function readRateLimitReset({ ghBin = 'gh', resource = 'core', exec = execFileSync } = {}) {
  let raw;
  try {
    raw = exec(ghBin, ['api', 'rate_limit'], { encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
  let bucket;
  try {
    bucket = JSON.parse(String(raw))?.resources?.[resource];
  } catch {
    return null;
  }
  const resetAt = Number(bucket?.reset);
  const remaining = Number(bucket?.remaining);
  if (!Number.isSafeInteger(resetAt) || resetAt <= 0) return null;
  return { resetAt, remaining: Number.isSafeInteger(remaining) ? remaining : null };
}

function failClosed({ label, resource, resetAt, nowMs, why, log, kind = 'primary', failOpen = false }) {
  const minutes = resetAt > 0 ? Math.max(0, Math.ceil((resetAt * 1000 - nowMs) / 60_000)) : null;
  const when = resetAt > 0 ? `reset ${isoFromEpoch(resetAt)} (fra ${minutes} min)` : 'reset non leggibile da `gh api rate_limit`';
  const cause = kind === 'secondary'
    ? 'limite secondario o 429 «too many requests»'
    : '403 «API rate limit exceeded»';
  // Con `failOpen` il verdetto lo decide il gate chiamante: un `::error::` in
  // uno step che poi esce verde manderebbe a cercare un rosso che non c'e'.
  const outcome = failOpen
    ? 'lettura abbandonata, il gate chiamante decide il fail-open'
    : 'fail-closed, nessun verdetto su dati non letti';
  const message = `${label}: GitHub API rate limit esaurito sul bucket REST \`${resource}\` del token (${cause}), ${when}; ${why} — ${outcome}. ${rateLimitMarker({ resource, resetAt })}`;
  log(`::${failOpen ? 'warning' : 'error'} title=GitHub API rate limit::${message}`);
  throw new GitHubRateLimitError(message, { resource, resetAt, kind });
}

/**
 * Esegue `gh <args>` e restituisce lo stdout; su un rate limit primario attende
 * il reset (se vicino) e riprova una volta, altrimenti lancia
 * `GitHubRateLimitError` dopo aver emesso l'annotation. Ogni altro errore di
 * `gh` risale invariato. Tutte le dipendenze sono iniettabili per i test.
 */
export function ghWithRateLimitRetry(args, {
  ghBin = 'gh',
  resource = 'core',
  context = '',
  exec = execFileSync,
  execOptions = {},
  now = () => Date.now(),
  sleep = sleepSync,
  random = Math.random,
  maxWaitMs = envInt('GH_RATE_LIMIT_MAX_WAIT_MS', RATE_LIMIT_MAX_WAIT_MS),
  jitterMaxMs = envInt('GH_RATE_LIMIT_JITTER_MS', DEFAULT_JITTER_MAX_MS),
  budget = processBudget,
  includeSecondary = false,
  failOpen = false,
  log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  // Nessuno `stdio` esplicito: come l'`execFileSync` che sostituisce, lo
  // stderr di `gh` resta visibile nel log E disponibile su `error.stderr`.
  const run = () => exec(ghBin, args, { encoding: 'utf8', maxBuffer: MAX_BUFFER, ...execOptions });
  const label = context || `gh ${args.slice(0, 2).join(' ')}`;
  const isSecondary = (error) => includeSecondary
    && !isPrimaryRateLimitError(errorText(error))
    && isSecondaryRateLimitError(errorText(error));
  let secondary = false;
  try {
    return run();
  } catch (error) {
    secondary = isSecondary(error);
    if (!secondary && !isPrimaryRateLimitError(errorText(error))) throw error;
  }

  if (secondary) {
    // Nessun reset da leggere: una sola attesa fissa, entro il tetto e il
    // budget del processo, poi un solo retry.
    if (SECONDARY_RATE_LIMIT_WAIT_MS > maxWaitMs || !(budget.waits > 0)) {
      const why = budget.waits > 0
        ? `oltre l'attesa massima di ${Math.round(maxWaitMs / 60_000)} min`
        : 'attesa gia\' spesa in questo processo';
      failClosed({ label, resource, resetAt: 0, nowMs: now(), kind: 'secondary', failOpen, why, log });
    }
    budget.waits -= 1;
    log(`::warning title=GitHub API rate limit::${label}: limite secondario o 429 — attendo ${Math.ceil(SECONDARY_RATE_LIMIT_WAIT_MS / 1000)} s e riprovo una volta.`);
    sleep(SECONDARY_RATE_LIMIT_WAIT_MS);
    try {
      return run();
    } catch (error) {
      const primaryAfter = isPrimaryRateLimitError(errorText(error));
      if (!primaryAfter && !isSecondary(error)) throw error;
      failClosed({ label, resource, resetAt: 0, nowMs: now(), kind: primaryAfter ? 'primary' : 'secondary', failOpen, why: 'ancora limitato dopo l\'attesa (unico retry speso)', log });
    }
  }

  const state = readRateLimitReset({ ghBin, resource, exec });
  const nowMs = now();
  if (!state) {
    failClosed({ label, resource, resetAt: 0, nowMs, failOpen, why: 'senza reset non si puo\' attendere in modo verificabile', log });
  }
  const jitterCap = Math.max(0, jitterMaxMs);
  const jitterFloor = Math.min(JITTER_MIN_MS, jitterCap);
  const jitterMs = Math.round(jitterFloor + random() * (jitterCap - jitterFloor));
  // `remaining > 0`: il bucket si e' gia' ricaricato fra il 403 e la lettura, e
  // `reset` descrive la finestra SUCCESSIVA. Attenderla sarebbe un'ora persa.
  const waitMs = state.remaining !== null && state.remaining > 0
    ? jitterMs
    : Math.max(0, state.resetAt * 1000 - nowMs) + jitterMs;
  if (waitMs > maxWaitMs) {
    failClosed({ label, resource, resetAt: state.resetAt, nowMs, failOpen, why: `oltre l'attesa massima di ${Math.round(maxWaitMs / 60_000)} min`, log });
  }
  if (!(budget.waits > 0)) {
    failClosed({ label, resource, resetAt: state.resetAt, nowMs, failOpen, why: 'attesa fino al reset gia\' spesa in questo processo', log });
  }
  budget.waits -= 1;
  log(`::warning title=GitHub API rate limit::${label}: bucket REST \`${resource}\` esaurito, reset ${isoFromEpoch(state.resetAt)} — attendo ${Math.ceil(waitMs / 1000)} s e riprovo una volta.`);
  sleep(waitMs);
  try {
    return run();
  } catch (error) {
    // Dopo l'attesa il retry puo' tornare un 429 o un limite secondario: per
    // chi li ha chiesti (`includeSecondary`, i gate) e' ancora un rate limit,
    // non un errore qualunque che scavalcherebbe il fail-open.
    const secondaryAfter = isSecondary(error);
    if (!secondaryAfter && !isPrimaryRateLimitError(errorText(error))) throw error;
    const after = secondaryAfter ? null : readRateLimitReset({ ghBin, resource, exec });
    failClosed({ label, resource, resetAt: after?.resetAt || state.resetAt, nowMs: now(), kind: secondaryAfter ? 'secondary' : 'primary', failOpen, why: 'ancora limitato dopo l\'attesa (unico retry speso)', log });
  }
  return ''; // irraggiungibile: failClosed lancia sempre
}

/** Frase fissa del fail-open, scelta dal proprietario il 2026-12-05. */
export const GATE_FAIL_OPEN_REASON = 'quota API esaurita, fail-open per scelta del proprietario';

/**
 * Il gate chiude VERDE perche' non ha potuto leggere: lo dice in modo
 * esplicito nel log (`::warning::`), nel summary dello step e nell'output
 * `fail_open=true` (letto da `tests.yml` per marcare il job, e quindi dal
 * native auto-merge gate, che non arruola una PR il cui verdetto non e' stato
 * letto). Se `fail_open=true` non si puo' scrivere in `GITHUB_OUTPUT` (o
 * manca, dentro Actions) il gate NON chiude verde: senza l'output lo step
 * marcatore resterebbe skipped e il native gate prenderebbe il check verde per
 * un verdetto letto. Esce 1 con `::error::`. Il summary resta best-effort.
 * Tutte le dipendenze sono iniettabili per i test.
 */
export function reportGateFailOpen({
  gate,
  subject,
  error = null,
  detail = '',
  env = process.env,
  append = appendFileSync,
  log = (line) => console.log(line),
  exit = (code) => process.exit(code),
} = {}) {
  const resetAt = Number.isSafeInteger(error?.resetAt) && error.resetAt > 0 ? error.resetAt : 0;
  const resource = error?.resource || 'core';
  const reset = resetAt > 0 ? `reset ${isoFromEpoch(resetAt)}` : 'reset non leggibile';
  const kind = error?.kind === 'secondary' ? 'limite secondario o 429' : 'limite primario (403)';
  const line = `${subject}: ${GATE_FAIL_OPEN_REASON} (${gate}; ${kind}; ${reset}${detail ? `; ${detail}` : ''}). ${rateLimitMarker({ resource, resetAt })}`;
  log(`::warning title=${gate}: fail-open per quota API::${line}`);
  const write = (file, text) => {
    if (!file) return;
    try {
      append(file, text);
    } catch (writeError) {
      log(`${gate}: impossibile scrivere ${file} (${String(writeError).slice(0, 120)}).`);
    }
  };
  const outputMissing = !env.GITHUB_OUTPUT && env.GITHUB_ACTIONS === 'true';
  let outputFailed = outputMissing;
  if (env.GITHUB_OUTPUT) {
    try {
      append(env.GITHUB_OUTPUT, 'fail_open=true\n');
    } catch (writeError) {
      outputFailed = true;
      log(`${gate}: impossibile scrivere ${env.GITHUB_OUTPUT} (${String(writeError).slice(0, 120)}).`);
    }
  }
  if (outputFailed) {
    log(`::error title=${gate}: fail-open non registrabile::${subject}: l'output \`fail_open=true\` non e' scrivibile, quindi il job non puo' dichiarare il fail-open al native auto-merge. Resto rosso.`);
    exit(1);
    return line;
  }
  write(env.GITHUB_STEP_SUMMARY, [
    `### ${gate}: fail-open`,
    '',
    `**${subject}**: ${GATE_FAIL_OPEN_REASON}.`,
    '',
    `- bucket \`${resource}\`, ${kind}, ${reset}`,
    ...(detail ? [`- ${detail}`] : []),
    '- il native auto-merge non arruola questa HEAD senza un `## LGTM` letto davvero sulla HEAD',
    '',
  ].join('\n'));
  return line;
}

function parseCliArgs(argv) {
  const options = { ghBin: 'gh', resource: 'core', context: '' };
  const separator = argv.indexOf('--');
  if (separator < 0 || separator === argv.length - 1) {
    throw new Error('uso: gh-rate-limit.mjs [--gh <path>] [--resource <r>] [--context <testo>] -- <argomenti gh>');
  }
  const own = argv.slice(0, separator);
  for (let i = 0; i < own.length; i += 2) {
    const [flag, value] = [own[i], own[i + 1]];
    if (value === undefined) throw new Error(`valore mancante per ${flag}`);
    if (flag === '--gh') options.ghBin = value;
    else if (flag === '--resource') options.resource = value;
    else if (flag === '--context') options.context = value;
    else throw new Error(`opzione sconosciuta: ${flag}`);
  }
  if (!/^[a-z_]+$/.test(options.resource)) throw new Error(`risorsa non valida: ${options.resource}`);
  return { options, ghArgs: argv.slice(separator + 1) };
}

function cli(argv) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`gh-rate-limit: ${error.message}\n`);
    return 2;
  }
  try {
    const out = ghWithRateLimitRetry(parsed.ghArgs, {
      ...parsed.options,
      // Lo stderr di `gh` passa comunque per il catch qui sotto: `pipe` evita
      // che finisca due volte nel log dello step.
      execOptions: { stdio: ['ignore', 'pipe', 'pipe'] },
    });
    process.stdout.write(out);
    return 0;
  } catch (error) {
    if (error instanceof GitHubRateLimitError) return 1;
    if (error?.stderr) process.stderr.write(String(error.stderr));
    else process.stderr.write(`gh-rate-limit: ${String(error?.message || error)}\n`);
    return Number.isInteger(error?.status) && error.status > 0 ? error.status : 1;
  }
}

// Confronto sui path REALI: se la directory passa per un symlink (su macOS
// `/var` -> `/private/var`) `import.meta.url` e `argv[1]` differiscono, e una
// CLI che non parte uscirebbe 0 con stdout vuoto — cioe' un body «vuoto» letto
// come valido dallo step che la redirige in un file.
const isDirectRun = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1] || ''));
  } catch {
    return false;
  }
})();

if (isDirectRun) process.exitCode = cli(process.argv.slice(2));
