#!/usr/bin/env node
/**
 * section-manifest-completeness.mjs — controllo di completezza del manifest
 * delle pagine di una sezione cantonale dopo (o prima di) un render
 * incrementale.
 *
 * Decisione del proprietario (2026-12-05): un push normale ripubblica solo le
 * pagine toccate, ma nessuna sezione deve restare incompleta. Il manifest
 * scritto dal publisher (`edge/sections/_page-manifests/<sezione>.json`) elenca
 * le pagine realmente online; le pagine articolo ATTESE si ricavano dal
 * sorgente della revisione resa (registro + mappa degli slug, per le quattro
 * locali). Un giro incrementale conserva le voci precedenti e aggiunge solo gli
 * articoli resi e verificati: se un push e' stato sostituito dalla coda
 * `queue: single`, un articolo nuovo di quel push manca dal manifest.
 *
 *   --phase pre   prima del render: le voci mancanti che il giro stesso rendera'
 *                 (`--ids-json`) non contano. Un manifest assente o illeggibile
 *                 e' incompleto (prima pubblicazione: serve il full-section).
 *   --phase post  dopo il publish: il manifest deve contenere TUTTE le voci.
 *
 * Uso:
 *   node scripts/ci/section-manifest-completeness.mjs --section canton-ti \
 *     [--phase pre|post] [--ids-json '["id"]'] [--manifest-file f.json] \
 *     [--format json|bool]
 *
 * Stampa `true`/`false` (--format bool) o il verdetto JSON; il motivo va su
 * stderr come `::notice::`. Esce 0 anche con un manifest incompleto (e' una
 * risposta, non un errore); esce 1 solo per un uso errato o un'eccezione, che
 * il chiamante tratta come «non dimostrato» e quindi come full-section.
 */
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Chiavi edge delle pagine articolo attese che il manifest non elenca.
 * Pura: `expected` e' l'elenco `{id, locale, edgeKey}` della release;
 * `manifestDoc` e' null per manifest assente/illeggibile (tutto manca).
 */
export function missingManifestArticlePages({ expected = [], manifestDoc = null, renderedIds = [] } = {}) {
  const covered = new Set(renderedIds.map(String));
  const listed = new Set();
  const rows = manifestDoc?.pages?.article;
  if (Array.isArray(rows)) for (const row of rows) if (typeof row?.edgeKey === 'string') listed.add(row.edgeKey);
  return expected
    .filter((page) => !listed.has(page.edgeKey) && !covered.has(String(page.id)))
    .map((page) => page.edgeKey)
    .sort();
}

/** Verdetto completo; `state` e' lo stato del manifest (ok|absent|unknown|file). */
export function manifestCompleteness({ section, expected, manifest, renderedIds = [], phase = 'post' }) {
  if (phase !== 'pre' && phase !== 'post') throw new Error(`fase non valida: ${phase}`);
  const state = manifest?.state ?? 'unknown';
  const manifestDoc = state === 'ok' || state === 'file' ? manifest.doc : null;
  const ids = phase === 'pre' ? renderedIds : [];
  const missing = missingManifestArticlePages({ expected, manifestDoc, renderedIds: ids });
  // Un manifest non letto non prova niente, nemmeno con zero pagine attese.
  const readable = manifestDoc !== null;
  return {
    section,
    phase,
    state,
    complete: readable && missing.length === 0,
    expectedCount: expected.length,
    missingCount: missing.length,
    missing: missing.slice(0, 20),
  };
}

function parseArgs(argv) {
  const out = { phase: 'post', format: 'json', ids: [], section: '', manifestFile: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${flag} richiede un valore`);
      return argv[i];
    };
    if (flag === '--section') out.section = value();
    else if (flag === '--phase') out.phase = value();
    else if (flag === '--format') out.format = value();
    else if (flag === '--manifest-file') out.manifestFile = value();
    else if (flag === '--ids-json') {
      const parsed = JSON.parse(value() || '[]');
      if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== 'string' || !id)) {
        throw new Error('--ids-json richiede un array JSON di id');
      }
      out.ids = parsed;
    } else throw new Error(`argomento sconosciuto: ${flag}`);
  }
  if (!/^canton-[a-z0-9-]+$/.test(out.section)) throw new Error('--section richiede una sezione cantonale');
  if (!['pre', 'post'].includes(out.phase)) throw new Error('--phase accetta pre o post');
  if (!['json', 'bool'].includes(out.format)) throw new Error('--format accetta json o bool');
  return out;
}

export async function main(argv = process.argv.slice(2), {
  rootDir = ROOT_DIR,
  loadPublisher = () => import('../publish-section-pages.mjs'),
  loadManifestLib = () => import('../lib/section-page-manifest.mjs'),
  cdnBase = null,
  write = (text) => process.stdout.write(text),
  log = (text) => process.stderr.write(text),
} = {}) {
  const args = parseArgs(argv);
  const { articleReleaseSnapshot } = await loadPublisher();
  const expected = articleReleaseSnapshot(rootDir, args.section);
  let manifest;
  if (args.manifestFile) {
    const doc = JSON.parse(readFileSync(args.manifestFile, 'utf8'));
    const { pageManifestErrors } = await loadManifestLib();
    const errors = pageManifestErrors(doc, { section: args.section });
    manifest = errors.length === 0 ? { state: 'file', doc } : { state: 'unknown', reason: errors.join('; ') };
  } else {
    const { fetchPageManifest, pageManifestUrl } = await loadManifestLib();
    const base = cdnBase ?? (await import('../lib/article-render-pipeline.mjs')).CDN_BASE;
    manifest = await fetchPageManifest(pageManifestUrl(args.section, base), { section: args.section });
  }
  const verdict = manifestCompleteness({
    section: args.section,
    expected,
    manifest,
    renderedIds: args.ids,
    phase: args.phase,
  });
  log(
    `::notice::manifest ${args.section} (${args.phase}): stato=${verdict.state}, attese=${verdict.expectedCount}, ` +
    `mancanti=${verdict.missingCount}${verdict.missing.length ? ` (${verdict.missing.slice(0, 3).join(', ')}…)` : ''}\n`,
  );
  write(args.format === 'bool' ? `${verdict.complete}\n` : `${JSON.stringify(verdict)}\n`);
  return verdict;
}

function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((error) => {
    console.error(`::error::section-manifest-completeness: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
