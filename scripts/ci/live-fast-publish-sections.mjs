#!/usr/bin/env node
/**
 * live-fast-publish-sections.mjs — quali sezioni cantonali hanno GIA' una run
 * viva di fast-publish-section.yml, qualunque sia il commit, l'evento o il
 * ruolo (push, reconcile, readiness-recovery, replay).
 *
 * Perche': il gruppo di concorrenza `fast-publish-<sezione>` e' `queue: single`
 * (1 in corso + 1 in attesa). Un recupero dispatchato mentre la sezione ha gia'
 * una run viva SOSTITUISCE il pending (lo cancella: e' il job `stage` da 8 s
 * cancellato di un push) e, ripetuto a ogni avanzamento di main, produce una
 * raffica di run tutte cancellate. I recuperi (reconcile, readiness-recovery)
 * chiedono qui se la sezione e' gia' coperta: una run viva rilegge la HEAD di
 * main quando prende lo slot e, alla sua conclusione, il reconcile riparte
 * (workflow_run) e ri-rileva ogni 404 ancora aperto. Rimandare non perde
 * articoli; dispatchare sopra una run viva si'.
 *
 * Attribuzione: le run dispatchate portano la sezione nel titolo; le run di
 * push (`auto`) la portano nei nomi dei job matrix `stage (<sezione>)` e
 * `finalize (<sezione>)`. Una run di push ancora in `resolve` non ha matrix:
 * resta non attribuita e non blocca nessuna sezione.
 *
 * Uso: node scripts/ci/live-fast-publish-sections.mjs --repo <owner/repo>
 *        [--exclude-run <id>] [--max-age-hours 6] [--runs-file <json>]
 * Stampa JSON: {"sections": ["canton-x", ...], "runs": {"canton-x": [ids]}, "unscoped": [ids]}.
 * Con `--guard-section <sezione>` (readiness-recovery di fast-publish-section.yml)
 * scrive `skip=true|false` su $GITHUB_OUTPUT (stdout se assente): una run viva (la corrente e'
 * esclusa) e' gia' proprietaria della sezione, quindi accodare una recovery in
 * piu' sostituirebbe il pending queue:single senza aggiungere copertura (la run
 * viva rilegge la HEAD di main e il reconcile ri-rileva ogni 404 aperto alla sua
 * conclusione). Lettura fallita: skip=false, la recovery si accoda come prima
 * (il costo e' una run, non una pagina persa); esce sempre 0, anche con
 * sezione non cantonale, --repo mancante o eccezioni inattese. Una run il cui
 * titolo porta `dry=true` non conta come viva: un dry-run non pubblica.
 * Solo builtin Node; le letture passano da `gh` (coordinatore o token CI).
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const SECTION_RE = /^canton-[a-z0-9-]+$/;
const TITLE_SECTION_RE = /^cover-publish-section\s*\/\s*([^/\s]+)\s*\//i;
// `run-name` del workflow: `... / dry=<inputs.dry_run> / c=...` (vuoto per i push).
const DRY_TITLE_RE = /\/\s*dry=true\s*(?:\/|$)/i;
const JOB_SECTION_RE = /^(?:publish|stage|finalize)\s*\(([^,)]+)(?:,[^)]*)?\)$/i;

/** Un dry-run non pubblica: non copre nessuna sezione. */
export function isDryTitle(title) {
  return DRY_TITLE_RE.test(String(title || ''));
}

export function sectionFromTitle(title) {
  const value = String(title || '').match(TITLE_SECTION_RE)?.[1]?.trim();
  return value && SECTION_RE.test(value) ? value : null;
}

export function sectionsFromJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  const found = jobs
    .map((job) => String(job?.name || '').match(JOB_SECTION_RE)?.[1]?.trim())
    .filter((section) => section && SECTION_RE.test(section));
  return [...new Set(found)].sort();
}

/**
 * @param {Array<object>} runs workflow_runs di fast-publish-section.yml
 * @param {{jobsForRun?: (run: object) => Promise<Array<object>|null>, excludeRunId?: string|number, now?: number, maxAgeHours?: number}} options
 */
export async function liveSectionsFromRuns(runs, options = {}) {
  const { jobsForRun = async () => null, excludeRunId = '', now = Date.now(), maxAgeHours = 6 } = options;
  const exclude = String(excludeRunId || '');
  const cutoff = now - maxAgeHours * 3_600_000;
  const bySection = new Map();
  const unscoped = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!LIVE_STATUSES.has(String(run?.status || '').toLowerCase())) continue;
    if (exclude && String(run.id) === exclude) continue;
    const created = Date.parse(run.created_at || run.createdAt || '');
    if (Number.isFinite(created) && created < cutoff) continue;
    const runTitle = run.display_title ?? run.displayTitle;
    // Un dry-run non e' ne' viva ne' non attribuita: niente ricaduta sui job.
    if (isDryTitle(runTitle)) continue;
    let sections = [];
    const titled = sectionFromTitle(runTitle);
    if (titled) {
      sections = [titled];
    } else {
      try {
        sections = sectionsFromJobs(await jobsForRun(run));
      } catch {
        sections = [];
      }
    }
    if (sections.length === 0) {
      unscoped.push(run.id);
      continue;
    }
    for (const section of sections) {
      if (!bySection.has(section)) bySection.set(section, []);
      bySection.get(section).push(run.id);
    }
  }
  const sections = [...bySection.keys()].sort();
  return {
    sections,
    runs: Object.fromEntries(sections.map((section) => [section, bySection.get(section)])),
    unscoped,
  };
}

function ghJson(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}

function flattenPages(pages, key) {
  return (Array.isArray(pages) ? pages : [pages]).flatMap((page) => (Array.isArray(page?.[key]) ? page[key] : []));
}

function readRunsFromGh(repo, maxAgeHours, now) {
  const since = new Date(now - maxAgeHours * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const pages = ghJson([
    'api', '--paginate', '--slurp', '-X', 'GET',
    `repos/${repo}/actions/workflows/fast-publish-section.yml/runs`,
    '-f', 'branch=main', '-f', 'per_page=100', '-f', `created=>=${since}`,
  ]);
  return flattenPages(pages, 'workflow_runs');
}

function readJobsFromGh(repo, run) {
  const pages = ghJson([
    'api', '--paginate', '--slurp', '-X', 'GET',
    `repos/${repo}/actions/runs/${run.id}/jobs`, '-f', 'per_page=100',
  ]);
  return flattenPages(pages, 'jobs');
}

function parseArgs(argv) {
  const args = { repo: '', excludeRun: '', maxAgeHours: 6, runsFile: '', guardSection: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--repo') args.repo = value;
    else if (flag === '--exclude-run') args.excludeRun = value;
    else if (flag === '--max-age-hours') args.maxAgeHours = Number(value);
    else if (flag === '--runs-file') args.runsFile = value;
    else if (flag === '--guard-section') args.guardSection = value;
    else throw new Error(`argomento sconosciuto: ${flag}`);
    i += 1;
  }
  if (!args.runsFile && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(args.repo)) throw new Error('--repo owner/repo obbligatorio');
  if (!Number.isFinite(args.maxAgeHours) || args.maxAgeHours <= 0) throw new Error('--max-age-hours non valido');
  return args;
}

function writeSkipOutput(skip) {
  const line = `skip=${skip}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
  else process.stdout.write(line);
}

// Il modo guard non fa mai fallire il job: ogni errore (argomenti, sezione non
// cantonale, lettura GitHub, eccezione inattesa) diventa skip=false + warning.
async function guardMain(argv) {
  let skip = false;
  let section = '';
  try {
    const args = parseArgs(argv);
    section = args.guardSection;
    if (!SECTION_RE.test(section)) throw new Error('sezione non cantonale: nessuna guardia');
    if (!args.repo) throw new Error('--repo owner/repo obbligatorio');
    const now = Date.now();
    const live = await liveSectionsFromRuns(readRunsFromGh(args.repo, args.maxAgeHours, now), {
      excludeRunId: args.excludeRun,
      now,
      maxAgeHours: args.maxAgeHours,
      jobsForRun: async (run) => readJobsFromGh(args.repo, run),
    });
    skip = live.sections.includes(section);
    if (skip) console.error(`::notice::recovery readiness-timeout non accodata per ${section}: la sezione ha gia' una run viva; il reconciler riprende ogni 404 aperto`);
  } catch (error) {
    skip = false;
    console.error(`::warning::guardia run vive non applicabile o run non leggibili (${error?.message || error}): la recovery per ${section || 'la sezione'} si accoda come prima`);
  }
  writeSkipOutput(skip);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--guard-section')) return guardMain(argv);
  const args = parseArgs(argv);
  const now = Date.now();
  const runs = args.runsFile
    ? flattenPages(JSON.parse(readFileSync(args.runsFile, 'utf8')), 'workflow_runs')
    : readRunsFromGh(args.repo, args.maxAgeHours, now);
  const result = await liveSectionsFromRuns(runs, {
    excludeRunId: args.excludeRun,
    now,
    maxAgeHours: args.maxAgeHours,
    jobsForRun: async (run) => (args.repo ? readJobsFromGh(args.repo, run) : null),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`::warning::live-fast-publish-sections: ${error.message}`);
    process.exit(process.argv.includes('--guard-section') ? 0 : 1);
  });
}
