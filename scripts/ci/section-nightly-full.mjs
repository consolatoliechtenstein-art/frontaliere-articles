#!/usr/bin/env node
/**
 * section-nightly-full.mjs — passaggio notturno full-section delle sezioni
 * cantonali live, una volta al giorno per sezione.
 *
 * Decisione del proprietario (2026-12-05): un push normale ripubblica solo le
 * pagine toccate; la ricostruzione completa resta per il rebootstrap e per un
 * passaggio notturno. Questo script e' il passaggio notturno: lo muove il loop
 * clock esterno (i cron di GitHub partono 4-5 volte al giorno e non sono un
 * orologio), quindi e' pensato per essere chiamato spesso e NON ripetere il
 * lavoro:
 *
 *  - finestra UTC (default 00:00-08:00): fuori finestra non fa niente;
 *  - una sezione e' «fatta» per il giorno UTC quando esiste una run
 *    dispatchata con nonce `nightly-full-<AAAAMMGG>-<sezione>` e `dry=false`
 *    ancora viva o conclusa con successo; una run fallita permette un nuovo
 *    tentativo, fino a `--max-attempts` (default 2) per sezione e giorno;
 *  - al massimo `--max-dispatch` sezioni per chiamata, e mai oltre `--max-live`
 *    sezioni con una run viva di fast-publish-section (i runner sono scarsi:
 *    il passaggio notturno cede al lavoro dei push);
 *  - un dispatch senza `article_ids` e senza `bootstrap` e' per il finalize un
 *    full-section (stessa via di un rebootstrap, senza stage ne' replay API).
 *
 * Uso: node scripts/ci/section-nightly-full.mjs --repo owner/repo
 *        [--dry-run] [--now ISO] [--window-start 0] [--window-end 8]
 *        [--max-dispatch 4] [--max-live 4] [--max-attempts 2]
 *        [--busy-json '{"sections":["canton-x"]}'] [--force]
 * Stampa il piano JSON. Solo builtin Node; le chiamate GitHub passano da `gh`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = 'fast-publish-section.yml';
const SECTION_RE = /^canton-[a-z0-9-]+$/;
const TITLE_RE = /^cover-publish-section\s*\/\s*(canton-[a-z0-9-]+)\s*\/\s*nonce=(nightly-full-(\d{8})-(canton-[a-z0-9-]+))\s*\/\s*dry=(true|false)\s*\//i;
const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

export function utcDay(date) {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

export function nightlyNonce(date, section) {
  if (!SECTION_RE.test(section)) throw new Error(`sezione non valida: ${section}`);
  return `nightly-full-${utcDay(date)}-${section}`;
}

/** Tentativi produttivi del giorno per sezione, letti dai titoli delle run. */
export function nightlyAttempts(runs, day) {
  const bySection = new Map();
  for (const run of Array.isArray(runs) ? runs : []) {
    const match = String(run?.display_title ?? run?.displayTitle ?? '').match(TITLE_RE);
    if (!match || match[3] !== day || match[1] !== match[4] || match[5].toLowerCase() === 'true') continue;
    const entry = bySection.get(match[1]) ?? { attempts: 0, satisfied: false };
    entry.attempts += 1;
    const status = String(run.status ?? '').toLowerCase();
    if (ACTIVE_STATUSES.has(status) || (status === 'completed' && run.conclusion === 'success')) entry.satisfied = true;
    bySection.set(match[1], entry);
  }
  return bySection;
}

/**
 * Piano puro: quali sezioni dispatchare adesso.
 * @param {{now: Date, sections: string[], runs: object[], busySections?: string[], windowStart?: number,
 *   windowEnd?: number, maxDispatch?: number, maxLive?: number, maxAttempts?: number, force?: boolean}} input
 */
export function planNightlyFull({
  now,
  sections,
  runs,
  busySections = [],
  windowStart = 0,
  windowEnd = 8,
  maxDispatch = 4,
  maxLive = 4,
  maxAttempts = 2,
  force = false,
}) {
  const hour = now.getUTCHours();
  const day = utcDay(now);
  const plan = { day, inWindow: true, dispatch: [], done: [], busy: [], exhausted: [], deferred: [] };
  if (!force && !(hour >= windowStart && hour < windowEnd)) {
    plan.inWindow = false;
    return plan;
  }
  const attempts = nightlyAttempts(runs, day);
  const busy = new Set(busySections);
  const pending = [];
  for (const section of [...sections].sort()) {
    const entry = attempts.get(section);
    if (entry?.satisfied) plan.done.push(section);
    else if (entry && entry.attempts >= maxAttempts) plan.exhausted.push(section);
    else if (busy.has(section)) plan.busy.push(section);
    else pending.push(section);
  }
  const room = Math.max(0, Math.min(maxDispatch, maxLive - busy.size));
  for (const section of pending.slice(0, room)) {
    plan.dispatch.push({ section, nonce: nightlyNonce(now, section), cohort: `nightly-full-${day}` });
  }
  plan.deferred = pending.slice(room);
  return plan;
}

/** Sezioni cantonali R2 dichiarate live nel registro e ancora attive nel core. */
export async function liveSections({ rootDir = ROOT_DIR, loadEligible = async () => (await import('./fast-publish-section.mjs')).r2SectionEligible } = {}) {
  const registry = JSON.parse(readFileSync(path.join(rootDir, 'sections/registry.json'), 'utf8'));
  const eligible = await loadEligible();
  return Object.entries(registry.sections ?? {})
    .filter(([id, entry]) => SECTION_RE.test(id) && entry?.status === 'live' && eligible(id) === true)
    .map(([id]) => id)
    .sort();
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function parseArgs(argv) {
  const out = { dryRun: false, force: false, busy: [] };
  const number = (flag, value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} richiede un intero non negativo`);
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${flag} richiede un valore`);
      return argv[i];
    };
    if (flag === '--repo') out.repo = value();
    else if (flag === '--dry-run') out.dryRun = true;
    else if (flag === '--force') out.force = true;
    else if (flag === '--now') out.now = new Date(value());
    else if (flag === '--window-start') out.windowStart = number(flag, value());
    else if (flag === '--window-end') out.windowEnd = number(flag, value());
    else if (flag === '--max-dispatch') out.maxDispatch = number(flag, value());
    else if (flag === '--max-live') out.maxLive = number(flag, value());
    else if (flag === '--max-attempts') out.maxAttempts = number(flag, value());
    else if (flag === '--busy-json') {
      const parsed = JSON.parse(value() || '{}');
      out.busy = Array.isArray(parsed) ? parsed : (parsed.sections ?? []);
    } else throw new Error(`argomento sconosciuto: ${flag}`);
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repo ?? '')) throw new Error('--repo richiede owner/repo');
  if (out.now && Number.isNaN(out.now.getTime())) throw new Error('--now non e\' una data valida');
  return out;
}

export async function main(argv = process.argv.slice(2), {
  listSections = liveSections,
  listRuns = (repo, day) => {
    const since = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
    const pages = JSON.parse(gh([
      'api', '--paginate', '--slurp', '-X', 'GET', `repos/${repo}/actions/workflows/${WORKFLOW}/runs`,
      '-f', 'event=workflow_dispatch', '-f', 'per_page=100', '-f', `created=>=${since}`,
    ]));
    return pages.flatMap((page) => page.workflow_runs ?? []);
  },
  dispatch = (repo, item) => gh([
    'workflow', 'run', WORKFLOW, '--repo', repo, '--ref', 'main',
    '-f', `section=${item.section}`, '-f', 'dry_run=false',
    '-f', `dispatch_nonce=${item.nonce}`, '-f', `dispatch_cohort=${item.cohort}`,
  ]),
  write = (text) => process.stdout.write(text),
} = {}) {
  const args = parseArgs(argv);
  const now = args.now ?? new Date();
  const sections = await listSections();
  const runs = listRuns(args.repo, utcDay(now));
  const plan = planNightlyFull({
    now,
    sections,
    runs,
    busySections: args.busy,
    windowStart: args.windowStart,
    windowEnd: args.windowEnd,
    maxDispatch: args.maxDispatch,
    maxLive: args.maxLive,
    maxAttempts: args.maxAttempts,
    force: args.force,
  });
  const failed = [];
  if (!args.dryRun) {
    for (const item of plan.dispatch) {
      try {
        dispatch(args.repo, item);
      } catch (error) {
        failed.push({ section: item.section, error: String(error?.message ?? error).split('\n')[0] });
      }
    }
  }
  write(`${JSON.stringify({ ...plan, dryRun: args.dryRun, failed })}\n`);
  return failed.length === 0 ? 0 : 1;
}

function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.error(`::error::section-nightly-full: ${error?.message ?? error}`);
      process.exitCode = 1;
    },
  );
}
