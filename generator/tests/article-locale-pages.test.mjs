/**
 * Quali articoli hanno una pagina in una lingua, e cosa ne consegue per le
 * pagine d'archivio della sitemap e per la griglia dell'hub. `node --test`.
 *
 * Il sito pubblica articoli con lingue parziali (IT piu' le lingue verificate):
 * la lingua mancante non ha pagina, link, feed ne' hreflang. Due script del
 * corpus ELENCANO pagine e devono usare la regola dell'emettitore:
 *
 *   - `build-api.mjs` contava le pagine d'archivio sull'unione non filtrata,
 *     uguale per tutte le lingue: una lingua che perdeva articoli fino a
 *     scendere di una pagina annunciava una page-N inesistente;
 *   - `refresh-hub-landing.mjs` non filtrava le card: l'hub localizzato linkava
 *     pagine non emesse.
 *
 * Il rendering delle card sta in un modulo TypeScript che un `node --test`
 * nudo non carica: qui si prova la regola sul modulo puro e, a livello di
 * sorgente, che i due script la usino.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  archiveSlugsForLocale,
  archivePageLocs,
  archivePagesByLocale,
  articleHasLocalePage,
  createBodyPresence,
  isArticleLocalePageEmitted,
} from '../../scripts/lib/corpus-sections.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const buildApi = fs.readFileSync(path.join(ROOT, 'scripts', 'build-api.mjs'), 'utf8');
const hubWriter = fs.readFileSync(path.join(ROOT, 'scripts', 'refresh-hub-landing.mjs'), 'utf8');

const LOCALES = ['it', 'en', 'de', 'fr'];

/** Fixture: id, quali lingue hanno slug e quali hanno il corpo. */
function fixture(rows) {
  const urlSlugs = {};
  const bodies = new Set();
  for (const { id, slugs = LOCALES, bodies: bodyLocales = LOCALES } of rows) {
    urlSlugs[id] = Object.fromEntries(slugs.map((l) => [l, `${l}-${id}`]));
    for (const l of bodyLocales) bodies.add(`${l}/${id}`);
  }
  const hasBody = (locale, id) => bodies.has(`${locale}/${id}`);
  return { union: rows.map((r) => r.id), urlSlugs, hasBody };
}

/** Il vecchio calcolo: una sola catena, uguale per tutte le lingue. */
function legacyLocs(total, pageSize, baseOf) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const out = [];
  for (const locale of LOCALES) {
    for (let page = 1; page <= pages; page++) {
      const base = baseOf(locale);
      out.push({ locale, page, loc: page === 1 ? base : `${base.slice(0, -1)}/page-${page}/` });
    }
  }
  return out;
}

const baseOf = (locale) => `${locale === 'it' ? '' : `/${locale}`}/articoli/tutti/`;

test('la regola «pagina emessa» e\' quella dell\'engine: slug della lingua e, se non it, corpo', () => {
  assert.equal(isArticleLocalePageEmitted('slug', true, true), true);
  assert.equal(isArticleLocalePageEmitted('slug', true, false), false, 'corpo IT senza corpo della lingua');
  assert.equal(isArticleLocalePageEmitted('slug', false, false), true, 'senza corpo IT non si giudica: resta lo slug');
  assert.equal(isArticleLocalePageEmitted(undefined, true, true), false);
  assert.equal(isArticleLocalePageEmitted('  ', true, true), false);
  assert.equal(isArticleLocalePageEmitted('', false, false), false);
});

test('articleHasLocalePage: slug mancante, corpo mancante, riga assente, italiano', () => {
  const { urlSlugs, hasBody } = fixture([
    { id: 'completo' },
    { id: 'senza-corpo-de', bodies: ['it', 'en', 'fr'] },
    { id: 'senza-slug-fr', slugs: ['it', 'en', 'de'] },
    { id: 'solo-it', slugs: ['it'], bodies: ['it'] },
  ]);
  assert.equal(articleHasLocalePage('completo', 'de', urlSlugs, hasBody), true);
  assert.equal(articleHasLocalePage('senza-corpo-de', 'de', urlSlugs, hasBody), false);
  assert.equal(articleHasLocalePage('senza-corpo-de', 'en', urlSlugs, hasBody), true);
  assert.equal(articleHasLocalePage('senza-slug-fr', 'fr', urlSlugs, hasBody), false);
  assert.equal(articleHasLocalePage('solo-it', 'it', urlSlugs, hasBody), true);
  assert.equal(articleHasLocalePage('solo-it', 'en', urlSlugs, hasBody), false);
  // Articolo che il registro slug non descrive: invariato (incluso).
  assert.equal(articleHasLocalePage('fuori-registro', 'de', urlSlugs, hasBody), true);
});

test('createBodyPresence legge un elenco per lingua e tollera una cartella assente', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-pages-'));
  try {
    for (const [locale, ids] of [['it', ['a', 'b']], ['en', ['a']]]) {
      fs.mkdirSync(path.join(root, 'content', 'blog-body', locale), { recursive: true });
      for (const id of ids) fs.writeFileSync(path.join(root, 'content', 'blog-body', locale, `${id}.ts`), 'export {};\n');
    }
    fs.writeFileSync(path.join(root, 'content', 'blog-body', 'it', 'nota.txt'), 'x');
    const hasBody = createBodyPresence(fs, path, root, 'content/blog-body', LOCALES);
    assert.equal(hasBody('it', 'a'), true);
    assert.equal(hasBody('it', 'b'), true);
    assert.equal(hasBody('it', 'nota'), false, 'solo i file .ts sono corpi');
    assert.equal(hasBody('en', 'b'), false);
    assert.equal(hasBody('de', 'a'), false, 'cartella della lingua assente');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('una lingua che perde articoli fino a scendere di una pagina ha una pagina in meno, le altre no', () => {
  const pageSize = 2;
  // 5 articoli: 3 pagine con pageSize 2. In DE ne restano 3 con pagina (2 pagine);
  // in FR ne restano 4 (2 pagine); EN completo (3 pagine).
  const { union, urlSlugs, hasBody } = fixture([
    { id: 'a1' },
    { id: 'a2', bodies: ['it', 'en', 'fr'] },
    { id: 'a3', bodies: ['it', 'en', 'fr'] },
    { id: 'a4', slugs: ['it', 'en', 'de'] },
    { id: 'a5' },
  ]);
  const pages = archivePagesByLocale({ union, urlSlugs, locales: LOCALES, pageSize, hasBody });
  assert.deepEqual(pages, { it: 3, en: 3, de: 2, fr: 2 });

  const locs = archivePageLocs(pages, baseOf).map((row) => row.loc);
  assert.ok(locs.includes('/articoli/tutti/page-3/'));
  assert.ok(locs.includes('/en/articoli/tutti/page-3/'));
  assert.ok(!locs.includes('/de/articoli/tutti/page-3/'), 'DE non ha la terza pagina');
  assert.ok(locs.includes('/de/articoli/tutti/page-2/'));
  assert.ok(!locs.includes('/fr/articoli/tutti/page-3/'), 'FR non ha la terza pagina');
});

test('con dati completi su 4 lingue l\'elenco e\' identico a quello di prima', () => {
  for (const [count, pageSize] of [[1, 100], [100, 100], [101, 100], [250, 100], [5, 2]]) {
    const { union, urlSlugs, hasBody } = fixture(Array.from({ length: count }, (_, i) => ({ id: `art-${i}` })));
    const pages = archivePagesByLocale({ union, urlSlugs, locales: LOCALES, pageSize, hasBody });
    assert.deepEqual(archivePageLocs(pages, baseOf), legacyLocs(count, pageSize, baseOf), `${count} articoli`);
  }
});

test('un\'unione vuota o una lingua senza articoli emette comunque la pagina 1', () => {
  const empty = fixture([]);
  assert.deepEqual(
    archivePagesByLocale({ ...empty, locales: LOCALES, pageSize: 100 }),
    { it: 1, en: 1, de: 1, fr: 1 },
  );
  const onlyIt = fixture([{ id: 'x', slugs: ['it'], bodies: ['it'] }]);
  assert.deepEqual(
    archivePagesByLocale({ ...onlyIt, locales: LOCALES, pageSize: 100 }),
    { it: 1, en: 1, de: 1, fr: 1 },
  );
});

test('checkout parziale senza corpi IT: resta la regola dello slug, come nell\'engine', () => {
  const { union, urlSlugs } = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  const noBodies = () => false;
  assert.equal(archiveSlugsForLocale(union, urlSlugs, 'de', noBodies).size, 3);
});

test('pageSize non valido e\' un errore, non una divisione per zero', () => {
  assert.throws(() => archivePagesByLocale({ union: [], urlSlugs: {}, locales: LOCALES, pageSize: 0, hasBody: () => true }));
});

test('build-api conta le pagine d\'archivio per lingua con la regola «pagina emessa»', () => {
  assert.match(buildApi, /archivePagesByLocale,\s*\n\s*createBodyPresence,[^}]*\} from '\.\/lib\/corpus-sections\.mjs'/);
  assert.match(buildApi, /archivePagesByLocale\(\{/);
  assert.match(buildApi, /archivePageLocs\(pagesByLocale,/);
  // La catena della sitemap non e' piu' «per ogni lingua, 1..pages dell'unione».
  assert.ok(
    !/for \(let page = 1; page <= pages; page\+\+\)/.test(buildApi),
    'build-api annuncia ancora le pagine con il conteggio dell\'unione, uguale per tutte le lingue',
  );
  // Il gate sulla catena dell'unione e il manifest restano quelli di prima.
  assert.match(buildApi, /countSourceArchiveHtmlPages\(ROOT, section\)/);
  assert.match(buildApi, /archiveHtmlPages\[section\] = pages;/);
  // Si usano le pagine di main E del lockstep: nessun import di funzioni che
  // esistono solo nel lockstep.
  assert.ok(!/isArticleLocalePageEmitted/.test(buildApi));
  assert.ok(!/articleArchiveSlugsForLocale/.test(buildApi));
});

test('l\'hub filtra le card senza pagina nella lingua e passa anche il predicato all\'engine', () => {
  assert.match(hubWriter, /import \{ CORPUS_SECTIONS, articleHasLocalePage, createBodyPresence \} from '\.\/lib\/corpus-sections\.mjs'/);
  assert.match(hubWriter, /const hasLocalePage = \(id\) => articleHasLocalePage\(id, locale, slugMap, hasBody\);/);
  assert.match(hubWriter, /const sorted = sortedAll\.filter\(\(art\) => hasLocalePage\(art\.id\)\);/);
  assert.match(hubWriter, /renderArticleHubCards\(\{\s*\n\s*articles: sorted,/);
  assert.match(hubWriter, /^\s*hasLocalePage,$/m);
  assert.match(hubWriter, /createBodyPresence\(fs, path, ROOT, section\.bodyDir, BODY_LOCALES\)/);
  // Il filtro viene PRIMA del taglio a `limit`: la griglia resta piena.
  assert.ok(hubWriter.indexOf('sortedAll.filter') < hubWriter.indexOf('renderArticleHubCards({'));
});

test('hub: nessuna card /de/ per un articolo senza corpo de, e il successivo prende il suo posto', () => {
  // Stessa selezione dello script: registro ordinato per data, filtro per lingua,
  // poi il taglio a `limit`; l'href di una card e' `<prefisso>/<sezione>/<slug>/`.
  const registry = [
    { id: 'nuovo-senza-de', date: '2026-12-05' },
    { id: 'recente', date: '2026-12-04' },
    { id: 'vecchio', date: '2026-12-03' },
  ];
  const { urlSlugs, hasBody } = fixture([
    { id: 'nuovo-senza-de', bodies: ['it', 'en', 'fr'] },
    { id: 'recente' },
    { id: 'vecchio' },
  ]);
  const limit = 2;
  const sortedAll = [...registry].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const cardsFor = (locale) => sortedAll
    .filter((art) => articleHasLocalePage(art.id, locale, urlSlugs, hasBody))
    .slice(0, limit)
    .map((art) => `/${locale}/sezione/${urlSlugs[art.id][locale]}/`);

  assert.deepEqual(cardsFor('de'), ['/de/sezione/de-recente/', '/de/sezione/de-vecchio/']);
  assert.ok(!cardsFor('de').some((href) => href.includes('nuovo-senza-de')));
  assert.deepEqual(cardsFor('en'), ['/en/sezione/en-nuovo-senza-de/', '/en/sezione/en-recente/']);
});
