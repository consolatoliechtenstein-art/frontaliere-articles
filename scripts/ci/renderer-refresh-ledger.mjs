#!/usr/bin/env node
/**
 * Tranche ledger for the shared article-renderer refresh.
 *
 * WHY. A renderer refresh walks ~7.5k articles in 128-ID batches chained
 * through `refresh-shared-renderer.yml` -> `fast-publish-article.yml` ->
 * `continue_renderer_refresh`. Until this ledger the only trace of progress
 * was each run's step summary and the per-batch handoff artifact: "896/7462"
 * could not be reconstructed, and an interrupted tranche could only resume
 * from a cursor copied by hand out of an old summary.
 *
 * WHERE IT LIVES. The refresh already keeps its state in Actions artifacts
 * (the handoff), so the ledger is one more artifact, named after the tranche
 * (`renderer-refresh-ledger-<scope>-<planCommit>`). Committing it to main
 * would add ~59 orchestration pushes per tranche, each one waking every
 * push-triggered workflow in a runner queue that is already the bottleneck.
 * Every confirmed batch uploads a fresh copy with 90-day retention; if a
 * tranche sits idle longer, the ledger expires and the next dispatch starts
 * from the beginning (republishing is idempotent). The tranche key includes
 * the scope on purpose: `frontaliere` and `all` are different plans.
 * writtenPaths/confirmedPaths are sums over recorded batches, replays
 * included; pages are counted once per article via the article set.
 *
 * WHEN IT ADVANCES. Only `record`, run by the publisher's continuation job,
 * appends a batch, and that job runs only after the publish job succeeded
 * and its origin gate answered 200 for every written path. A failed, red or
 * cancelled batch never reaches `record`, so the ledger keeps the last
 * confirmed cursor and the next dispatch for the same plan commit resumes
 * there. Recording is idempotent per handoff nonce and counts articles as a
 * set, so a replayed batch cannot inflate the total.
 *
 * Commands (all write JSON or plain lines, never secrets):
 *   artifact-name --plan-commit <sha> --scope <scope>
 *   pick-artifact --name <name>              (stdin: artifacts API pages)
 *   resume --ledger <file> --plan-commit <sha> --scope <scope>
 *          --after-cursor <cursor> [--ledger-run <id>]
 *   carry  --ledger <file> --plan <plan.json> --plan-commit <sha>
 *          --out <file> [--ledger-run <id>] [--summary <file>]
 *   record --ledger <file> --handoff <file> --child-run <id>
 *          --written <n> --confirmed <n> --out <file> [--summary <file>]
 *   status --ledger <file>
 *   confirm-pages --fingerprints <tsv> [--push-state <tsv>] --timeout-seconds <n>
 *          [--deadline-epoch <s>] [--run-key <key>]
 *
 * WHAT "CONFIRMED" MEANS. The publish job's hard gate probes article URLs
 * and its fingerprint wait samples one page per shard/locale. A refresh batch
 * also rewrites bridges, archive pages and hub landings, so `confirm-pages`
 * checks the bytes of EVERY page in published-fingerprints.tsv on the origin
 * (pages of a locale left to a newer remote publish are reported as
 * superseded, not written). `record` refuses a batch unless written equals
 * confirmed, and the publisher's continuation records before dispatching.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const RENDERER_REFRESH_LEDGER_SCHEMA = 1;
export const RENDERER_REFRESH_LEDGER_FILE = 'renderer-refresh-ledger.json';
const SCOPES = new Set(['all', 'frontaliere', 'svizzera']);
const SECTIONS = new Set(['frontaliere', 'svizzera']);
const SHA = /^[a-f0-9]{40}$/u;
const RUN_ID = /^[1-9][0-9]*$/u;

function fail(message) {
  throw new Error(message);
}

function count(value, label) {
  const text = String(value ?? '').trim();
  if (!/^(0|[1-9][0-9]*)$/u.test(text)) fail(`${label} must be a non-negative integer, got "${text}"`);
  return Number(text);
}

function runId(value, label) {
  const text = String(value ?? '').trim();
  if (!RUN_ID.test(text)) fail(`${label} must be a GitHub run id, got "${text}"`);
  return text;
}

function trancheKey({ planCommit, scope }) {
  if (!SHA.test(String(planCommit ?? ''))) fail(`plan commit must be a full lowercase SHA, got "${planCommit}"`);
  if (!SCOPES.has(scope)) fail(`unknown renderer refresh scope: ${scope}`);
  return { planCommit, scope };
}

export function rendererRefreshLedgerArtifactName(tranche) {
  const { planCommit, scope } = trancheKey(tranche);
  return `renderer-refresh-ledger-${scope}-${planCommit}`;
}

export function emptyRendererRefreshLedger({ planCommit, scope, total = null, batchCount = null }) {
  trancheKey({ planCommit, scope });
  return {
    schema: RENDERER_REFRESH_LEDGER_SCHEMA,
    planCommit,
    scope,
    total,
    batchCount,
    cursor: null,
    remainingCount: total,
    updatedByRun: null,
    batches: [],
  };
}

/** Validate a parsed ledger and, when given, its tranche. */
export function validateRendererRefreshLedger(ledger, expected = null) {
  if (!ledger || typeof ledger !== 'object' || ledger.schema !== RENDERER_REFRESH_LEDGER_SCHEMA) {
    fail('renderer refresh ledger has an unknown schema');
  }
  trancheKey(ledger);
  if (expected && (ledger.planCommit !== expected.planCommit || ledger.scope !== expected.scope)) {
    fail(`renderer refresh ledger belongs to ${ledger.scope}@${ledger.planCommit}, not ${expected.scope}@${expected.planCommit}`);
  }
  if (!Array.isArray(ledger.batches)) fail('renderer refresh ledger has no batch list');
  for (const field of ['total', 'batchCount', 'remainingCount']) {
    if (ledger[field] !== null && !(Number.isSafeInteger(ledger[field]) && ledger[field] >= 0)) {
      fail(`renderer refresh ledger ${field} is invalid`);
    }
  }
  for (const batch of ledger.batches) {
    if (!batch || typeof batch.nonce !== 'string' || !SECTIONS.has(batch.section)
      || !Array.isArray(batch.articleIds) || batch.articleIds.length === 0
      || typeof batch.cursor !== 'string' || !RUN_ID.test(String(batch.childRunId))
      || batch.writtenPaths !== batch.confirmedPaths) {
      fail('renderer refresh ledger contains an unconfirmed or malformed batch');
    }
  }
  return ledger;
}

function readLedgerFile(file, expected) {
  if (!file || !existsSync(file)) return null;
  return validateRendererRefreshLedger(JSON.parse(readFileSync(file, 'utf8')), expected);
}

function checkLedgerRun(ledger, ledgerRun) {
  if (!ledgerRun) return;
  if (!ledger) fail(`ledger artifact from run ${ledgerRun} was located but its file is missing`);
  if (String(ledger.updatedByRun) !== String(ledgerRun)) {
    fail(`renderer refresh ledger was written by run ${ledger.updatedByRun}, but the artifact comes from run ${ledgerRun}`);
  }
}

/**
 * Pick the newest live ledger artifact uploaded from main. Accepts the
 * `gh api --paginate --slurp` array of pages or a single page.
 */
export function pickRendererRefreshLedgerArtifact(pages, name) {
  const list = (Array.isArray(pages) ? pages : [pages]).flatMap((page) => page?.artifacts ?? []);
  const candidates = list.filter((artifact) => artifact?.name === name
    && artifact.expired === false
    && Number.isSafeInteger(artifact.id) && artifact.id > 0
    && artifact.workflow_run?.head_branch === 'main'
    && RUN_ID.test(String(artifact.workflow_run?.id ?? ''))
    && (artifact.workflow_run.head_repository_id === undefined
      || artifact.workflow_run.head_repository_id === artifact.workflow_run.repository_id));
  candidates.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id);
  const [newest] = candidates;
  return newest ? { artifactId: newest.id, runId: String(newest.workflow_run.id) } : null;
}

/**
 * Cursor for the planner. An explicit cursor (the continuation chain always
 * passes one) wins; an empty one resumes after the last confirmed batch.
 */
export function resolveRendererRefreshCursor({ ledger, afterCursor = '' }) {
  const explicit = String(afterCursor ?? '');
  const recorded = ledger?.cursor ?? '';
  if (explicit) {
    return {
      cursor: explicit,
      source: 'input',
      warning: recorded && recorded !== explicit
        ? `after_cursor ${explicit} differs from the ledger's last confirmed cursor ${recorded}`
        : null,
    };
  }
  if (recorded) return { cursor: recorded, source: 'ledger', warning: null };
  return { cursor: '', source: 'start', warning: null };
}

/** The ledger this run hands to its publisher: prior state plus plan totals. */
export function carryRendererRefreshLedger({ ledger, plan, planCommit }) {
  const tranche = { planCommit, scope: plan?.scope };
  trancheKey(tranche);
  if (!Number.isSafeInteger(plan.total) || !Number.isSafeInteger(plan.batchCount)) {
    fail('renderer refresh plan has no total or batch count');
  }
  const base = ledger
    ? structuredClone(validateRendererRefreshLedger(ledger, tranche))
    : emptyRendererRefreshLedger({ ...tranche, total: plan.total, batchCount: plan.batchCount });
  if (base.total !== null && base.total !== plan.total) {
    fail(`plan commit ${planCommit} now plans ${plan.total} articles, the ledger recorded ${base.total}`);
  }
  base.total = plan.total;
  base.batchCount = plan.batchCount;
  if (base.remainingCount === null) base.remainingCount = plan.total;
  return base;
}

/**
 * Append one batch the publisher confirmed on the origin. Throws, leaving
 * the ledger unchanged, unless every written path was confirmed.
 */
export function recordRendererRefreshBatch(ledger, {
  handoff, childRunId, writtenPaths, confirmedPaths, confirmedAt = new Date().toISOString(),
}) {
  const tranche = { planCommit: handoff?.planCommit, scope: handoff?.scope };
  trancheKey(tranche);
  const written = count(writtenPaths, 'written paths');
  const confirmed = count(confirmedPaths, 'confirmed paths');
  if (written !== confirmed) {
    fail(`batch ${handoff.nonce} is not confirmed: ${confirmed}/${written} written paths answered on the origin`);
  }
  const child = runId(childRunId, 'child run id');
  if (typeof handoff.nonce !== 'string' || !handoff.nonce || !SECTIONS.has(handoff.section)
    || !Array.isArray(handoff.articleIds) || handoff.articleIds.length === 0
    || typeof handoff.nextCursor !== 'string' || !handoff.nextCursor
    || !Number.isSafeInteger(handoff.remainingCount) || handoff.remainingCount < 0) {
    fail('renderer refresh handoff is malformed');
  }
  const next = ledger
    ? structuredClone(validateRendererRefreshLedger(ledger, tranche))
    : emptyRendererRefreshLedger({ ...tranche, total: handoff.total ?? null, batchCount: handoff.batchCount ?? null });
  if (next.batches.some((batch) => batch.nonce === handoff.nonce)) return next;
  next.batches.push({
    nonce: handoff.nonce,
    batchIndex: Number.isSafeInteger(handoff.batchIndex) ? handoff.batchIndex : null,
    section: handoff.section,
    cursor: handoff.nextCursor,
    remainingCount: handoff.remainingCount,
    childRunId: child,
    articleIds: [...handoff.articleIds],
    writtenPaths: written,
    confirmedPaths: confirmed,
    confirmedAt,
  });
  next.cursor = handoff.nextCursor;
  next.remainingCount = handoff.remainingCount;
  next.updatedByRun = child;
  return next;
}

export function rendererRefreshLedgerStatus(ledger) {
  const articles = new Set();
  const indexes = new Set();
  let writtenPaths = 0;
  let confirmedPaths = 0;
  for (const batch of ledger.batches) {
    for (const id of batch.articleIds) articles.add(`${batch.section}\0${id}`);
    indexes.add(batch.batchIndex ?? batch.nonce);
    writtenPaths += batch.writtenPaths;
    confirmedPaths += batch.confirmedPaths;
  }
  const confirmedArticles = articles.size;
  const remaining = ledger.remainingCount;
  return {
    planCommit: ledger.planCommit,
    scope: ledger.scope,
    confirmedBatches: indexes.size,
    batchCount: ledger.batchCount,
    confirmedArticles,
    total: ledger.total,
    remainingCount: remaining,
    writtenPaths,
    confirmedPaths,
    cursor: ledger.cursor,
    complete: remaining === 0,
    consistent: ledger.total !== null && remaining !== null && confirmedArticles + remaining === ledger.total,
  };
}

export function rendererRefreshLedgerSummaryLine(ledger) {
  const s = rendererRefreshLedgerStatus(ledger);
  const of = (value) => (value === null ? '?' : value);
  const check = s.consistent
    ? `${s.confirmedArticles} confermate + ${s.remainingCount} rimanenti = ${s.total}`
    : `INCOERENTE: ${s.confirmedArticles} confermate + ${of(s.remainingCount)} rimanenti != ${of(s.total)}`;
  return `- tranche ${s.confirmedBatches}/${of(s.batchCount)}, pagine confermate ${s.confirmedArticles}/${of(s.total)}`
    + ` (percorsi scritti ${s.writtenPaths}, confermati sull'origine ${s.confirmedPaths}, somma dei lotti registrati; ${check})`;
}

const ORIGIN_POLL_MS = 15 * 1000;
const DEADLINE_RESERVE_MS = 10 * 60 * 1000;

function pushStateKey(record) {
  return `${record.shard || 'unknown-shard'}\t${record.locale || 'unknown-locale'}`;
}

/**
 * Confirm every published page on the origin with a bounded worker pool.
 * `waitOne(record, remainingMs)` resolves when the origin serves the
 * recorded bytes and rejects on mismatch or timeout. Never throws for a page:
 * the counts are the result, and `record` decides.
 */
export async function confirmPublishedPages({
  records, pushState = null, waitOne, deadlineMs, now = Date.now, concurrency = 8,
}) {
  if (!Array.isArray(records)) fail('published page records must be an array');
  const superseded = records.filter((record) => pushState?.get?.(pushStateKey(record)) === 'remote-newer');
  const targets = records.filter((record) => !superseded.includes(record));
  const failures = [];
  let confirmed = 0;
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const record = targets[next];
      next += 1;
      const remaining = deadlineMs - now();
      if (remaining <= 0) {
        failures.push({ record, reason: 'confirmation budget exhausted' });
        continue;
      }
      try {
        await waitOne(record, remaining);
        confirmed += 1;
      } catch (error) {
        failures.push({ record, reason: String(error?.message ?? error).split('\n')[0] });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return { written: targets.length, confirmed, superseded: superseded.length, failures };
}

async function confirmPagesCommand(args, log) {
  const fingerprint = await import('./verify-served-fingerprint.mjs');
  const records = fingerprint.readFingerprintFile(args.fingerprints);
  const pushState = args['push-state'] && existsSync(args['push-state'])
    ? fingerprint.readPushStateFile(args['push-state'])
    : null;
  const timeoutMs = count(args['timeout-seconds'], 'timeout seconds') * 1000;
  let deadlineMs = Date.now() + timeoutMs;
  if (args['deadline-epoch']) {
    deadlineMs = Math.min(deadlineMs, count(args['deadline-epoch'], 'deadline epoch') * 1000 - DEADLINE_RESERVE_MS);
  }
  const fetchImpl = fingerprint.createCurlFetch();
  const runKey = args['run-key'] || 'local';
  const result = await confirmPublishedPages({
    records,
    pushState,
    deadlineMs,
    waitOne: (record, remaining) => fingerprint.waitForOrigin({
      records: [record], fetchImpl, timeoutMs: remaining, pollIntervalMs: ORIGIN_POLL_MS, runKey,
    }),
  });
  for (const { record, reason } of result.failures.slice(0, 20)) {
    log.error(`::warning::renderer refresh page not confirmed on the origin: ${record.locale} ${record.path}: ${reason}`);
  }
  if (result.failures.length > 20) log.error(`::warning::${result.failures.length - 20} more unconfirmed page(s)`);
  log.error(`[renderer-refresh-ledger] pages written=${result.written} confirmed=${result.confirmed} superseded=${result.superseded}`);
  log.log(`written_paths=${result.written}\nconfirmed_paths=${result.confirmed}\nsuperseded_paths=${result.superseded}`);
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--') || i + 1 >= argv.length) fail(`unexpected argument: ${key}`);
    args[key.slice(2)] = argv[i + 1];
    i += 1;
  }
  return args;
}

export async function main(argv = process.argv.slice(2), { stdin = () => readFileSync(0, 'utf8'), log = console } = {}) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const expected = () => ({ planCommit: args['plan-commit'], scope: args.scope });
  switch (command) {
    case 'artifact-name':
      log.log(rendererRefreshLedgerArtifactName(expected()));
      return;
    case 'pick-artifact': {
      const picked = pickRendererRefreshLedgerArtifact(JSON.parse(stdin()), args.name);
      if (picked) log.log(`artifact_id=${picked.artifactId}\nrun_id=${picked.runId}`);
      return;
    }
    case 'resume': {
      const ledger = readLedgerFile(args.ledger, expected());
      checkLedgerRun(ledger, args['ledger-run']);
      const resolved = resolveRendererRefreshCursor({ ledger, afterCursor: args['after-cursor'] });
      if (resolved.warning) log.error(`::warning::${resolved.warning}`);
      log.log(resolved.cursor);
      return;
    }
    case 'carry': {
      const plan = JSON.parse(readFileSync(args.plan, 'utf8'));
      const ledger = readLedgerFile(args.ledger, { planCommit: args['plan-commit'], scope: plan.scope });
      checkLedgerRun(ledger, args['ledger-run']);
      const carried = carryRendererRefreshLedger({ ledger, plan, planCommit: args['plan-commit'] });
      writeJson(args.out, carried);
      if (args.summary) {
        appendFileSync(args.summary, `${rendererRefreshLedgerSummaryLine(carried)} — prima di questo lotto\n`);
      }
      return;
    }
    case 'record': {
      const handoff = JSON.parse(readFileSync(args.handoff, 'utf8'));
      const ledger = readLedgerFile(args.ledger, { planCommit: handoff.planCommit, scope: handoff.scope });
      const next = recordRendererRefreshBatch(ledger, {
        handoff,
        childRunId: args['child-run'],
        writtenPaths: args.written,
        confirmedPaths: args.confirmed,
      });
      writeJson(args.out, next);
      if (args.summary) {
        appendFileSync(args.summary, `${rendererRefreshLedgerSummaryLine(next)} — lotto confermato\n`);
      }
      log.log(`artifact_name=${rendererRefreshLedgerArtifactName(next)}`);
      return;
    }
    case 'confirm-pages':
      await confirmPagesCommand(args, log);
      return;
    case 'status': {
      const ledger = readLedgerFile(args.ledger);
      if (!ledger) fail(`no renderer refresh ledger at ${args.ledger}`);
      log.log(JSON.stringify(rendererRefreshLedgerStatus(ledger), null, 2));
      return;
    }
    default:
      fail('usage: renderer-refresh-ledger.mjs artifact-name|pick-artifact|resume|carry|record|status|confirm-pages [--options]');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::[renderer-refresh-ledger] ${error.message}`);
    process.exitCode = 1;
  });
}
