#!/usr/bin/env node
/**
 * Bounded, resumable page plan for a shared article-renderer refresh.
 *
 * A renderer change wakes every registered article in the two Pages shards.
 * Passing that full plan to one fast-publish job can reserve more Pages
 * windows than the job timeout allows. This planner keeps the exact source
 * plan, but emits one safe-sized batch plus a stable cursor per invocation.
 */
import { sharedRenderRefreshPlan } from './fast-publish-section.mjs';

export const RENDERER_REFRESH_BATCH_SIZE = 128;
const SECTIONS = new Set(['frontaliere', 'svizzera']);
const CURSOR_SEPARATOR = '::';

export function rendererRefreshCursor({ section, id }) {
  if (!SECTIONS.has(section) || typeof id !== 'string' || !id) {
    throw new Error('renderer refresh cursor requires a known section and article id');
  }
  return `${section}${CURSOR_SEPARATOR}${Buffer.from(JSON.stringify(id)).toString('base64url')}`;
}

function parseCursor(cursor) {
  if (cursor === '' || cursor == null) return null;
  const value = String(cursor);
  const separator = value.indexOf(CURSOR_SEPARATOR);
  try {
    if (separator < 1) throw new Error('missing separator');
    const section = value.slice(0, separator);
    const encodedId = value.slice(separator + CURSOR_SEPARATOR.length);
    const id = JSON.parse(Buffer.from(encodedId, 'base64url').toString('utf8'));
    const parsed = { section, id };
    if (rendererRefreshCursor(parsed) !== value) throw new Error('non-canonical encoding');
    return parsed;
  } catch {
    throw new Error(`invalid renderer refresh cursor: ${value}`);
  }
}

/**
 * Return the next bounded batch after `afterCursor`.
 *
 * The 128-ID limit matches the observed 36/23 Pages windows: one article and
 * one bridge per ID fit the publisher's 256-path serialized batch. The
 * publisher still performs its own deadline preflight before any shard push.
 */
export function planRendererRefresh({
  scope = 'all',
  afterCursor = '',
  batchSize = RENDERER_REFRESH_BATCH_SIZE,
  sourcePlan = sharedRenderRefreshPlan(),
} = {}) {
  if (scope !== 'all' && !SECTIONS.has(scope)) {
    throw new Error(`unknown renderer refresh scope: ${scope}`);
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > RENDERER_REFRESH_BATCH_SIZE) {
    throw new Error(`batchSize must be an integer from 1 to ${RENDERER_REFRESH_BATCH_SIZE}`);
  }
  if (!Array.isArray(sourcePlan)) throw new Error('shared renderer plan must be an array');

  const rows = [];
  for (const target of sourcePlan) {
    if (!target || !SECTIONS.has(target.section) || !Array.isArray(target.ids)) {
      throw new Error('shared renderer plan contains an invalid section target');
    }
    if (scope !== 'all' && target.section !== scope) continue;
    const ids = target.ids;
    if (ids.some((id) => typeof id !== 'string' || !id)) {
      throw new Error(`shared renderer plan contains an invalid article id for ${target.section}`);
    }
    const unique = [...new Set(ids)].sort();
    if (unique.length !== ids.length || unique.some((id, index) => id !== ids[index])) {
      throw new Error(`shared renderer IDs must be unique and sorted for ${target.section}`);
    }
    for (const id of unique) rows.push({ section: target.section, id });
  }

  const cursor = parseCursor(afterCursor);
  let start = 0;
  if (cursor) {
    start = rows.findIndex((row) => row.section === cursor.section && row.id === cursor.id);
    if (start < 0) throw new Error(`renderer refresh cursor is not in the selected plan: ${afterCursor}`);
    start += 1;
  }

  const pending = rows.slice(start);
  const selected = [];
  const batchSection = pending[0]?.section;
  for (const row of pending) {
    if (selected.length >= batchSize || row.section !== batchSection) break;
    selected.push(row);
  }
  const remainingCount = pending.length - selected.length;
  const nextCursor = selected.length > 0 ? rendererRefreshCursor(selected.at(-1)) : null;
  const firstForSection = selected.length > 0
    && (!cursor || cursor.section !== selected[0].section);

  // Batches never cross a section, so the tranche length is counted per
  // section: completed rows before the cursor plus the rows still pending.
  // A chain that only follows nextCursor yields ceil(n / batchSize) per
  // section (59 for the observed 4541/2921 plan) and a stable batch index.
  const batchesFor = (count) => Math.ceil(count / batchSize);
  let batchesDone = 0;
  let batchCount = 0;
  for (const section of SECTIONS) {
    const done = rows.slice(0, start).filter((row) => row.section === section).length;
    const left = pending.filter((row) => row.section === section).length;
    batchesDone += batchesFor(done);
    batchCount += batchesFor(done) + batchesFor(left);
  }

  return {
    scope,
    batchSize,
    total: rows.length,
    batchCount,
    batchIndex: selected.length > 0 ? batchesDone + 1 : null,
    remainingBefore: pending.length,
    selected,
    remainingCount,
    nextCursor,
    resumeCursor: afterCursor || '',
    firstForSection,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--scope') args.scope = argv[++i];
    else if (argv[i] === '--after-cursor') args.afterCursor = argv[++i] ?? '';
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.stdout.write(`${JSON.stringify(planRendererRefresh(parseArgs(process.argv.slice(2))))}\n`);
  } catch (error) {
    console.error(`[renderer-refresh-plan] ${error.message}`);
    process.exitCode = 1;
  }
}
