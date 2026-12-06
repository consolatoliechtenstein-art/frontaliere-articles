#!/usr/bin/env node
/**
 * expected-locale-articles.mjs — per lingua, quali articoli devono avere una
 * pagina resa.
 *
 * Il passo «Validate what was rendered» di `fast-publish-article.yml` pretendeva
 * che OGNI lingua avesse una pagina per OGNI id pubblicato. Con la pubblicazione
 * parziale (decisione 17: italiano con le lingue verificate, la lingua che manca
 * e' in ripresa) un articolo non ha la pagina di quella lingua, e il gate
 * avrebbe fermato ogni pubblicazione parziale con «locale de has 0 article
 * path(s)».
 *
 * L'atteso NON si legge dal riepilogo del renderer (sarebbe il renderer che
 * giudica se stesso): si ricava dal sorgente con la regola unica del corpus,
 * `articleRowHasLocale` (corpus-sections.mjs). Una lingua e' attesa se la riga
 * della mappa slug ne ha lo slug; il corpo NON entra nell'atteso (un corpo
 * mancante con lo slug in riga deve restare un errore del passo, non sparire
 * dall'atteso); un articolo senza riga resta incluso. Un articolo completo da'
 * quindi l'atteso di sempre in tutte e quattro le lingue.
 *
 * Uso:
 *   node scripts/ci/expected-locale-articles.mjs --section <id> --ids '["a","b"]'
 *
 * Stampa `{ "it": [...], "en": [...], "de": [...], "fr": [...] }` (id ordinati).
 * Esce 1 per un uso errato o una sorgente illeggibile: il chiamante e' in
 * `set -e` e un atteso non dimostrato ferma il passo, non lo allarga.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../host/cantonSectionsBootstrap.mjs';
import { parseArticleUrlSlugs } from '../../engine/shared/articleReaderSource.mjs';
import {
  SECTION_LOCALES,
  articleRowHasLocale,
  sectionSourceSurfaces,
} from '../lib/corpus-sections.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * @param {{ root?: string, section: string, ids: readonly string[] }} args
 * @returns {Record<string, string[]>}
 */
export function expectedLocaleArticleIds({ root = ROOT_DIR, section, ids }) {
  const surfaces = sectionSourceSurfaces(section);
  const slugSource = fs.readFileSync(path.join(root, surfaces.slugFile), 'utf8');
  const urlSlugs = parseArticleUrlSlugs(slugSource, surfaces.slugExport);
  const unique = [...new Set(ids)];
  // Solo lo slug: il corpo di una lingua nasce e muore con il suo slug, quindi per un
  // corpus coerente «slug presente» e «pagina emessa» coincidono. Un corpo mancante con
  // lo slug in riga e' un corpus incoerente: l'atteso lo conserva e il passo
  // «Validate what was rendered» lo ferma, invece di togliere l'articolo dall'atteso.
  return Object.fromEntries(SECTION_LOCALES.map((locale) => [
    locale,
    unique.filter((id) => articleRowHasLocale(urlSlugs?.[id], locale)).sort(),
  ]));
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--section') out.section = argv[++i];
    else if (argv[i] === '--ids') out.ids = argv[++i];
    else if (argv[i] === '--root') out.root = argv[++i];
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let ids;
  try {
    ids = JSON.parse(args.ids ?? '');
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)) throw new Error('atteso un array di stringhe');
  } catch (error) {
    console.error(`expected-locale-articles: --ids non valido: ${error.message}`);
    process.exit(1);
  }
  if (!args.section) {
    console.error('expected-locale-articles: manca --section');
    process.exit(1);
  }
  try {
    process.stdout.write(`${JSON.stringify(expectedLocaleArticleIds({ root: args.root ?? ROOT_DIR, section: args.section, ids }))}\n`);
  } catch (error) {
    console.error(`expected-locale-articles: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
