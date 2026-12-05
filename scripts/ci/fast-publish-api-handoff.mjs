#!/usr/bin/env node
/**
 * CLI della consegna del finalize al listener API (FAST_PUBLISH_API_HANDOFF).
 * Il contratto e' in `scripts/lib/fast-publish-api-handoff.mjs`.
 *
 *   render-gate         (fast-publish-section-render.sh, risveglio `api-handoff-*`)
 *                       stampa `render` o `skip`. Ogni lettura non verificabile
 *                       stampa `render`: un render in piu' e' idempotente, un
 *                       salto sbagliato lascerebbe la release orfana.
 *   clear-after-render  cancella il marker solo se chiede ancora il commit del
 *                       nonce; un marker piu' recente (unito) resta. Esce 0.
 *   listener-dispatch   (fast-publish-api-only-listener.sh) riattiva le
 *                       sezioni consegnate e scrive `handoff_dispatch_count`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDN_BASE, reconcile } from '../reconcile-section-pages.mjs';
import { fetchPageManifest, pageManifestUrl } from '../lib/section-page-manifest.mjs';
import {
  API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS,
  apiHandoffRenderDecision,
  clearApiHandoff,
  fetchApiHandoff,
  parseApiHandoffAllowlist,
  parseApiHandoffNonce,
} from '../lib/fast-publish-api-handoff.mjs';
import { decideApiHandoffDispatch } from './fast-publish-api-only-decision.mjs';
import { isCommitDescendantOf } from './wait-fast-publish-api-readiness.mjs';

const log = (line) => process.stderr.write(`${line}\n`);

export async function renderGate(env = process.env, {
  fetchHandoffImpl = (section) => fetchApiHandoff(section, { cdnBase: CDN_BASE }),
  fetchPageManifestImpl = (section) => fetchPageManifest(pageManifestUrl(section, CDN_BASE), { section }),
  isDescendant = isCommitDescendantOf,
} = {}) {
  const wake = parseApiHandoffNonce(env.DISPATCH_NONCE);
  if (!wake || wake.section !== env.SECTION) {
    log(`::warning::nonce di risveglio ${env.DISPATCH_NONCE ?? ''} non coerente con la sezione ${env.SECTION ?? ''}: render`);
    return { render: true, reason: 'nonce non coerente' };
  }
  if (env.API_RELEASE_COMMIT && env.API_RELEASE_COMMIT !== wake.apiCommit) {
    log(`::warning::commit API ${env.API_RELEASE_COMMIT} diverso da quello del nonce ${wake.apiCommit}: render`);
    return { render: true, reason: 'commit API diverso dal nonce' };
  }
  const [marker, pageManifest] = await Promise.all([
    fetchHandoffImpl(wake.section),
    fetchPageManifestImpl(wake.section),
  ]);
  const decision = apiHandoffRenderDecision({ apiCommit: wake.apiCommit, marker, pageManifest, isDescendant });
  log(`::notice::risveglio ${env.DISPATCH_NONCE}: ${decision.render ? 'render' : 'render saltato'} (${decision.reason})`);
  return decision;
}

export async function clearAfterRender(env = process.env, {
  fetchHandoffImpl = (section) => fetchApiHandoff(section, { cdnBase: CDN_BASE }),
  clearHandoffImpl = (section) => clearApiHandoff(section),
} = {}) {
  const wake = parseApiHandoffNonce(env.DISPATCH_NONCE);
  if (!wake || wake.section !== env.SECTION) return { cleared: false, reason: 'nonce non di risveglio' };
  const marker = await fetchHandoffImpl(wake.section);
  if (marker.state === 'absent') return { cleared: false, reason: 'marker gia\' assente' };
  if (marker.state !== 'ok') {
    log(`::warning::marker di ${wake.section} non verificabile dopo il render (${marker.reason}): resta, lo segnala il reconcile`);
    return { cleared: false, reason: 'marker non verificabile' };
  }
  if (marker.doc.apiCommit !== wake.apiCommit) {
    log(`::notice::marker di ${wake.section} chiede ora ${marker.doc.apiCommit}: resta per il suo risveglio`);
    return { cleared: false, reason: 'marker su un altro commit' };
  }
  const cleared = clearHandoffImpl(wake.section);
  if (!cleared) log(`::warning::marker di ${wake.section} non cancellato: il prossimo risveglio rendera' di nuovo`);
  return { cleared, reason: cleared ? 'consegna consumata' : 'DELETE non confermato' };
}

function readLiveSections(repo) {
  const out = execFileSync('node', [
    'scripts/ci/live-fast-publish-sections.mjs', '--repo', repo,
    '--max-age-hours', String(API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS),
  ], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const parsed = JSON.parse(out);
  if (!Array.isArray(parsed?.sections)) throw new Error('elenco delle sezioni vive non valido');
  return parsed.sections;
}

function dispatchWake(repo, { section, apiCommit, nonce, target }, cohort) {
  const inputs = {
    section,
    article_ids: JSON.stringify(target?.ids ?? []),
    missing_page_paths: JSON.stringify(target?.missingPagePaths ?? []),
    known_missing_page_paths: JSON.stringify(target?.knownMissingPagePaths ?? []),
    bootstrap: String(target?.bootstrap === true),
    remove_stale_canton_rss_feeds: String(target?.removeStaleCantonRssFeeds === true),
    cleanup_inactive_surface: 'false',
    dry_run: 'false',
    replay_api_after_publish: 'false',
    coordinated_recovery: 'false',
    api_release_commit: apiCommit,
    dispatch_nonce: nonce,
    dispatch_cohort: cohort,
  };
  const args = ['workflow', 'run', 'fast-publish-section.yml', '--repo', repo, '--ref', 'main'];
  for (const [name, value] of Object.entries(inputs)) args.push('-f', `${name}=${value}`);
  execFileSync('gh', args, { stdio: ['ignore', 'inherit', 'inherit'] });
}

export async function listenerDispatch(env = process.env, {
  fetchHandoffImpl = (section) => fetchApiHandoff(section, { cdnBase: CDN_BASE }),
  releaseCommitImpl = async (sections) => (await reconcile({ sectionIds: sections, checkLandingContent: false, budgetMs: 120_000 }))?.apiCommit ?? null,
  liveSectionsImpl = readLiveSections,
  dispatchImpl = dispatchWake,
  isDescendant = isCommitDescendantOf,
} = {}) {
  const allowlist = [...parseApiHandoffAllowlist(env.FAST_PUBLISH_API_HANDOFF)].sort();
  const writeCount = (count) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `handoff_dispatch_count=${count}\n`);
  };
  if (allowlist.length === 0) {
    writeCount(0);
    return { dispatched: [], skipped: [] };
  }
  const markers = await Promise.all(allowlist.map((section) => fetchHandoffImpl(section)));
  const pending = markers.filter((marker) => marker.state !== 'absent').map((marker) => marker.section);
  if (pending.length === 0) {
    log(`::notice::nessuna consegna API pendente per ${allowlist.join(',')}`);
    writeCount(0);
    return { dispatched: [], skipped: [] };
  }
  let releaseCommit = null;
  let liveSections = null;
  try {
    releaseCommit = await releaseCommitImpl(pending);
    liveSections = liveSectionsImpl(env.REPO);
  } catch (error) {
    // Fail-closed: il marker resta per la prossima release o per il reconcile.
    log(`::warning::consegne API non riattivate (${error?.message ?? error}): i marker restano`);
    writeCount(0);
    return { dispatched: [], skipped: pending.map((section) => ({ section, reason: 'lettura fallita' })) };
  }
  const decision = decideApiHandoffDispatch({ allowlist, markers, releaseCommit, liveSections, isDescendant });
  for (const entry of decision.skipped) log(`::notice::consegna API di ${entry.section} non riattivata: ${entry.reason}`);
  const cohort = `api-handoff-${env.GITHUB_RUN_ID ?? '0'}-n${decision.targets.length}`;
  const dispatched = [];
  for (const target of decision.targets) {
    try {
      dispatchImpl(env.REPO, target, cohort);
      dispatched.push(target.section);
      log(`::notice::riattivato il finalize di ${target.section} con ${target.nonce}`);
    } catch (error) {
      log(`::warning::dispatch del risveglio ${target.nonce} fallito (${error?.message ?? error}): il marker resta`);
    }
  }
  writeCount(dispatched.length);
  return { dispatched, skipped: decision.skipped };
}

async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command === 'render-gate') {
    const decision = await renderGate();
    process.stdout.write(`${decision.render ? 'render' : 'skip'}\n`);
    return;
  }
  if (command === 'clear-after-render') {
    await clearAfterRender();
    return;
  }
  if (command === 'listener-dispatch') {
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(process.env.REPO ?? '')) throw new Error('REPO owner/repo obbligatorio');
    await listenerDispatch();
    return;
  }
  throw new Error('uso: fast-publish-api-handoff.mjs render-gate|clear-after-render|listener-dispatch');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    const command = process.argv[2];
    if (command === 'render-gate') {
      // Un gate rotto non salta mai il render.
      console.error(`::warning::render-gate non valutabile (${error?.message ?? error}): render`);
      process.stdout.write('render\n');
      return;
    }
    console.error(`::warning::fast-publish-api-handoff ${command ?? ''}: ${error?.message ?? error}`);
    process.exitCode = command === 'clear-after-render' ? 0 : 1;
  });
}
