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
  LEGACY_FALLBACK_BODY_ARTICLES_FILE,
  readLegacyFallbackBodyArticleIds,
  sectionLocalePagePredicate,
  sectionSourceSurfaces,
} from '../../scripts/lib/corpus-sections.mjs';
import { buildArticleUrlBlocks, buildFamilySectionSitemap, buildSitemap, publishedArticleLocales, SECTION_PATHS } from '../../scripts/lib/build-sitemap.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const buildApi = fs.readFileSync(path.join(ROOT, 'scripts', 'build-api.mjs'), 'utf8');
const hubWriter = fs.readFileSync(path.join(ROOT, 'scripts', 'refresh-hub-landing.mjs'), 'utf8');

const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * Elenco legacy PRESENTE e senza l'articolo in prova. I test della regola «slug e
 * corpo» lo passano esplicitamente: senza l'argomento vale l'elenco del checkout
 * (o, se il file manca, la regola precedente), e il risultato cambierebbe col
 * file sul disco.
 */
const NO_LEGACY_LIST = new Set();

/** Per i test che non riguardano i corpi: ogni pagina esiste. Il predicato resta obbligatorio. */
const ALL_PAGES_EXIST = () => true;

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
  // (slug, corpo della lingua, albero con corpi)
  assert.equal(isArticleLocalePageEmitted('slug', true, true), true);
  assert.equal(isArticleLocalePageEmitted('slug', false, true), false, 'albero con corpi, manca il corpo della lingua');
  assert.equal(isArticleLocalePageEmitted('slug', false, false), true, 'albero senza alcun corpo: non si giudica, resta lo slug');
  assert.equal(isArticleLocalePageEmitted(undefined, true, true), false);
  assert.equal(isArticleLocalePageEmitted('  ', true, true), false);
  assert.equal(isArticleLocalePageEmitted('', false, false), false);
});

test('un articolo senza corpo in NESSUNA lingua, in un albero che ha i corpi, non ha pagina fuori dall\'italiano', () => {
  const { urlSlugs, hasBody } = fixture([
    { id: 'completo' },
    { id: 'orfano', bodies: [] },
  ]);
  assert.equal(articleHasLocalePage('orfano', 'it', urlSlugs, hasBody, NO_LEGACY_LIST), true, 'la pagina IT nasce dalla voce SEO');
  for (const locale of ['en', 'de', 'fr']) {
    assert.equal(articleHasLocalePage('orfano', locale, urlSlugs, hasBody, NO_LEGACY_LIST), false, locale);
    assert.equal(articleHasLocalePage('completo', locale, urlSlugs, hasBody, NO_LEGACY_LIST), true, locale);
  }
});

test('articleHasLocalePage: slug mancante, corpo mancante, riga assente, italiano', () => {
  const { urlSlugs, hasBody } = fixture([
    { id: 'completo' },
    { id: 'senza-corpo-de', bodies: ['it', 'en', 'fr'] },
    { id: 'senza-slug-fr', slugs: ['it', 'en', 'de'] },
    { id: 'solo-it', slugs: ['it'], bodies: ['it'] },
  ]);
  assert.equal(articleHasLocalePage('completo', 'de', urlSlugs, hasBody, NO_LEGACY_LIST), true);
  assert.equal(articleHasLocalePage('senza-corpo-de', 'de', urlSlugs, hasBody, NO_LEGACY_LIST), false);
  assert.equal(articleHasLocalePage('senza-corpo-de', 'en', urlSlugs, hasBody, NO_LEGACY_LIST), true);
  assert.equal(articleHasLocalePage('senza-slug-fr', 'fr', urlSlugs, hasBody, NO_LEGACY_LIST), false);
  assert.equal(articleHasLocalePage('solo-it', 'it', urlSlugs, hasBody, NO_LEGACY_LIST), true);
  assert.equal(articleHasLocalePage('solo-it', 'en', urlSlugs, hasBody, NO_LEGACY_LIST), false);
  // Articolo che il registro slug non descrive: invariato (incluso).
  assert.equal(articleHasLocalePage('fuori-registro', 'de', urlSlugs, hasBody, NO_LEGACY_LIST), true);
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
    assert.equal(hasBody.treeHasBodies, true);
    assert.equal(createBodyPresence(fs, path, root, 'content/assente', LOCALES).treeHasBodies, false, 'nessun corpo: albero sparse');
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

test('checkout senza alcun corpo: resta la regola dello slug, come nell\'engine', () => {
  const { union, urlSlugs } = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locale-pages-sparse-'));
  try {
    const noBodies = createBodyPresence(fs, path, root, 'content/blog-body', LOCALES);
    assert.equal(archiveSlugsForLocale(union, urlSlugs, 'de', noBodies, NO_LEGACY_LIST).size, 3);
    // Un albero con corpi ma non quelli di questi articoli li giudica completi.
    fs.mkdirSync(path.join(root, 'content', 'blog-body', 'de'), { recursive: true });
    fs.writeFileSync(path.join(root, 'content', 'blog-body', 'de', 'altro.ts'), 'export {};\n');
    const someBodies = createBodyPresence(fs, path, root, 'content/blog-body', LOCALES);
    assert.equal(archiveSlugsForLocale(union, urlSlugs, 'de', someBodies, NO_LEGACY_LIST).size, 0);
    // Senza il file dell'elenco (engine di main) vale la regola precedente: nessun corpo dei 3 in nessuna lingua, restano sullo slug.
    assert.equal(archiveSlugsForLocale(union, urlSlugs, 'de', someBodies, null).size, 3);
    assert.equal(archiveSlugsForLocale(union, urlSlugs, 'it', someBodies, NO_LEGACY_LIST).size, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pageSize non valido e\' un errore, non una divisione per zero', () => {
  assert.throws(() => archivePagesByLocale({ union: [], urlSlugs: {}, locales: LOCALES, pageSize: 0, hasBody: () => true }));
});

test('build-api conta le pagine d\'archivio per lingua con la regola «pagina emessa»', () => {
  assert.match(buildApi, /archivePagesByLocale,\s*\n\s*createBodyPresence,\s*\n\s*sectionLocalePagePredicate,[^}]*\} from '\.\/lib\/corpus-sections\.mjs'/);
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

test('build-api passa la regola «pagina emessa» alle sitemap degli articoli e ai candidati news', () => {
  assert.match(buildApi, /const localePageEmitted = \(sectionId\) =>/);
  // Il predicato di sezione ha UN solo costruttore, in corpus-sections.mjs.
  assert.match(buildApi, /sectionLocalePagePredicate\(fs, path, ROOT, sectionId, \{ urlSlugs: slugMapOf\(sectionId\) \}\)/);
  assert.match(buildApi, /hasLocalePage: localePageEmitted\(section\.section\),/);
  // sitemap storica: settimo argomento di buildSitemap; news: settimo di collect.
  assert.equal(buildApi.match(/^\s*localePageEmitted\(section\.section\),$/gm)?.length, 2);
  assert.match(buildApi, /publishedArticleLocales\(a, paths, slugMap, shadowed, fallbackReasons, hasLocalePage\)/);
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
    .filter((art) => articleHasLocalePage(art.id, locale, urlSlugs, hasBody, NO_LEGACY_LIST))
    .slice(0, limit)
    .map((art) => `/${locale}/sezione/${urlSlugs[art.id][locale]}/`);

  assert.deepEqual(cardsFor('de'), ['/de/sezione/de-recente/', '/de/sezione/de-vecchio/']);
  assert.ok(!cardsFor('de').some((href) => href.includes('nuovo-senza-de')));
  assert.deepEqual(cardsFor('en'), ['/en/sezione/en-nuovo-senza-de/', '/en/sezione/en-recente/']);
});

// ── Sitemap: nessun <loc> e nessun alternate per una lingua senza corpo ───────

const locsOf = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const alternatesOf = (xml) => [...xml.matchAll(/hreflang="([a-z-]+)" href="([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
const SITEMAP_ROWS = [
  { id: 'completo' },
  { id: 'senza-corpo-de', bodies: ['it', 'en', 'fr'] },
  { id: 'orfano', bodies: [] },
];
const sitemapFixture = () => {
  const { urlSlugs, hasBody } = fixture(SITEMAP_ROWS);
  return {
    entries: SITEMAP_ROWS.map(({ id }) => ({ id, date: '2026-12-01' })),
    urlSlugs,
    hasLocalePage: (id, locale) => articleHasLocalePage(id, locale, urlSlugs, hasBody, NO_LEGACY_LIST),
  };
};

test('sitemap storica: una lingua senza corpo non ha alternate, l\'IT resta, il completo e\' identico', () => {
  const { entries, urlSlugs, hasLocalePage } = sitemapFixture();
  const withRule = buildSitemap(entries, 'frontaliere', urlSlugs, {}, new Set(), {}, hasLocalePage).xml;
  const blocks = withRule.match(/<url>[\s\S]*?<\/url>/g);
  assert.equal(blocks.length, 3, 'una <url> IT per articolo');
  const base = SECTION_PATHS.frontaliere;
  const block = (id) => blocks.find((b) => b.includes(`<loc>https://frontaliereticino.ch${base.it}it-${id}/</loc>`));

  const noDe = alternatesOf(block('senza-corpo-de'));
  assert.ok(!noDe.some((row) => row.startsWith('hreflang="de"') || row.startsWith('de ')), 'nessun alternate de');
  assert.deepEqual(noDe.map((row) => row.split(' ')[0]), ['it', 'en', 'fr', 'x-default']);
  assert.ok(!block('senza-corpo-de').includes('de-senza-corpo-de'));

  // Senza corpo in nessuna lingua: resta solo l'IT (e x-default), nessuna lingua inventata.
  assert.deepEqual(alternatesOf(block('orfano')).map((row) => row.split(' ')[0]), ['it', 'x-default']);

  // L'articolo completo e' byte per byte quello della sitemap senza la regola.
  const without = buildSitemap(entries, 'frontaliere', urlSlugs, {}, new Set(), {}, ALL_PAGES_EXIST).xml;
  const completeWithout = without.match(/<url>[\s\S]*?<\/url>/g).find((b) => b.includes('it-completo/'));
  assert.equal(block('completo'), completeWithout);
  assert.equal(alternatesOf(block('completo')).length, 5);
});

test('sitemap di famiglia: nessun <loc> ne\' alternate per la lingua senza corpo, il conteggio per lingua lo segue', () => {
  const { entries, urlSlugs, hasLocalePage } = sitemapFixture();
  const run = (extra = {}) => buildFamilySectionSitemap({
    section: 'canton-ti', entries, slugMap: urlSlugs, meta: {}, pageSize: 20, ...extra,
  });
  const built = run({ hasLocalePage });
  const articleLocs = locsOf(built.xml).filter((loc) => /\/(it|en|de|fr)-[a-z-]+\/$/.test(loc));
  assert.ok(articleLocs.includes(`https://frontaliereticino.ch${SECTION_PATHS['canton-ti'].en}en-senza-corpo-de/`));
  assert.ok(!articleLocs.some((loc) => loc.includes('de-senza-corpo-de')), 'nessun <loc> de');
  assert.ok(!articleLocs.some((loc) => loc.includes('-orfano/') && !/\/it-orfano\/$/.test(loc)), 'orfano: solo IT');
  assert.ok(!alternatesOf(built.xml).some((row) => row.includes('de-senza-corpo-de') || row.includes('de-orfano')));
  assert.deepEqual(built.articleLocaleCounts, { it: 3, en: 2, de: 1, fr: 2 });
  // Con dati completi la sitemap e' identica a quella senza la regola.
  const complete = fixture([{ id: 'a' }, { id: 'b' }]);
  const completeEntries = [{ id: 'a', date: '2026-12-01' }, { id: 'b', date: '2026-12-01' }];
  const args = { entries: completeEntries, slugMap: complete.urlSlugs };
  assert.equal(
    run({ ...args, hasLocalePage: (id, locale) => articleHasLocalePage(id, locale, complete.urlSlugs, complete.hasBody, NO_LEGACY_LIST) }).xml,
    run({ ...args, hasLocalePage: ALL_PAGES_EXIST }).xml,
  );
});

test('publishedArticleLocales: il predicato non tocca l\'italiano; «tutte le pagine esistono» lascia la sola regola dello slug', () => {
  const { entries, urlSlugs, hasLocalePage } = sitemapFixture();
  const paths = SECTION_PATHS.frontaliere;
  const orfano = entries.find((e) => e.id === 'orfano');
  assert.deepEqual(publishedArticleLocales(orfano, paths, urlSlugs, new Set(), {}, hasLocalePage).map((r) => r.locale), ['it']);
  assert.deepEqual(publishedArticleLocales(orfano, paths, urlSlugs, new Set(), {}, ALL_PAGES_EXIST).map((r) => r.locale), ['it', 'en', 'de', 'fr']);
});

test('il predicato «pagina emessa» e\' OBBLIGATORIO: senza, ogni funzione che decide gli URL localizzati lancia', () => {
  const { entries, urlSlugs } = sitemapFixture();
  const paths = SECTION_PATHS.frontaliere;
  const [first] = entries;
  for (const missing of [undefined, null, 'si', {}]) {
    assert.throws(() => publishedArticleLocales(first, paths, urlSlugs, new Set(), {}, missing), /hasLocalePage e' obbligatorio/);
    assert.throws(() => buildSitemap(entries, 'frontaliere', urlSlugs, {}, new Set(), {}, missing), /buildSitemap: hasLocalePage/);
    assert.throws(() => buildArticleUrlBlocks(entries, paths, urlSlugs, {}, new Set(), { hasLocalePage: missing }), /buildArticleUrlBlocks: hasLocalePage/);
    assert.throws(
      () => buildFamilySectionSitemap({ section: 'canton-ti', entries, slugMap: urlSlugs, meta: {}, pageSize: 20, hasLocalePage: missing }),
      /buildFamilySectionSitemap: hasLocalePage/,
    );
  }
  // Anche chiamando senza l'argomento, o senza opzioni.
  assert.throws(() => publishedArticleLocales(first, paths, urlSlugs), /obbligatorio/);
  assert.throws(() => buildSitemap(entries, 'frontaliere', urlSlugs, {}), /obbligatorio/);
  assert.throws(() => buildArticleUrlBlocks(entries, paths, urlSlugs, {}), /obbligatorio/);
  assert.throws(() => buildFamilySectionSitemap({ section: 'canton-ti', entries, slugMap: urlSlugs, meta: {}, pageSize: 20 }), /obbligatorio/);
});

test('sectionLocalePagePredicate: i corpi della sezione dal disco, la mappa slug del chiamante, una sola costruzione', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'section-predicate-'));
  try {
    // `frontaliere`: corpi in `<root>/<bodyDir>/<lingua>/<id>.ts`. Esempi inventati.
    const bodyDir = path.join(root, sectionSourceSurfaces('frontaliere').bodyDir);
    for (const [locale, ids] of Object.entries({ it: ['completo', 'senza-de'], en: ['completo', 'senza-de'], de: ['completo'], fr: ['completo', 'senza-de'] })) {
      fs.mkdirSync(path.join(bodyDir, locale), { recursive: true });
      for (const id of ids) fs.writeFileSync(path.join(bodyDir, locale, `${id}.ts`), '');
    }
    const { urlSlugs } = fixture([{ id: 'completo' }, { id: 'senza-de' }]);
    const predicate = sectionLocalePagePredicate(fs, path, root, 'frontaliere', { urlSlugs, legacyIds: NO_LEGACY_LIST });
    assert.equal(predicate('completo', 'de'), true);
    assert.equal(predicate('senza-de', 'de'), false, 'slug de presente, corpo de assente: nessuna pagina');
    assert.equal(predicate('senza-de', 'en'), true);
    assert.equal(predicate('senza-de', 'it'), true);
    assert.throws(() => sectionLocalePagePredicate(fs, path, root, 'frontaliere', {}), /urlSlugs/);
    assert.throws(() => sectionLocalePagePredicate(fs, path, root, 'sezione-che-non-esiste', { urlSlugs }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createBodyPresence espone le lingue con cui e\' costruito, e isLegacyFallbackArticle itera quelle (una sola fonte)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'body-locales-'));
  try {
    // Un corpo SOLO in `es`, una lingua che SECTION_LOCALES non conosce: se
    // l'insieme venisse da SECTION_LOCALES l'articolo parrebbe senza corpo.
    fs.mkdirSync(path.join(root, 'corpi', 'es'), { recursive: true });
    fs.mkdirSync(path.join(root, 'corpi', 'it'), { recursive: true });
    fs.writeFileSync(path.join(root, 'corpi', 'es', 'solo-es.ts'), '');
    fs.writeFileSync(path.join(root, 'corpi', 'it', 'altro.ts'), '');
    const hasBody = createBodyPresence(fs, path, root, 'corpi', ['it', 'en', 'de', 'fr', 'es']);
    assert.deepEqual([...hasBody.locales], ['it', 'en', 'de', 'fr', 'es']);
    assert.ok(Object.isFrozen(hasBody.locales));
    const urlSlugs = { 'solo-es': { it: 'it-solo-es', en: 'en-solo-es', de: 'de-solo-es', fr: 'fr-solo-es' }, 'senza-corpo': { it: 'a', en: 'b', de: 'c', fr: 'd' } };
    // Senza elenco (null): «senza corpo in nessuna lingua» e' deciso sulle lingue di `hasBody`.
    assert.equal(articleHasLocalePage('solo-es', 'de', urlSlugs, hasBody, null), false, 'ha un corpo (es): non e\' un legacy, il de non ha corpo');
    assert.equal(articleHasLocalePage('senza-corpo', 'de', urlSlugs, hasBody, null), true, 'nessun corpo in nessuna lingua di hasBody: legacy');
    // Lo stesso albero costruito sulle sole lingue di sezione non vede il corpo `es`.
    const narrower = createBodyPresence(fs, path, root, 'corpi', ['it', 'en', 'de', 'fr']);
    assert.equal(articleHasLocalePage('solo-es', 'de', urlSlugs, narrower, null), true, 'senza `es` l\'articolo non ha corpo: legacy');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── Elenco chiuso dei legacy: nessun corpo in nessuna lingua, pagine vive ────

const LEGACY_IDS = ['permesso-g-pro-contro-2026', 'iniziativa-salari-ticino', 'cantieri-traffico-a9-ticino'];

test('elenco legacy: file valido, assente (null e riga di log, NON elenco vuoto), malformato o con id non canonico (errore)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-list-'));
  try {
    const file = path.join(dir, 'legacy.json');
    const lines = [];
    const log = (line) => lines.push(line);
    assert.equal(readLegacyFallbackBodyArticleIds({ file, log }), null, 'file assente: nessun elenco, non un elenco vuoto');
    assert.equal(lines.length, 1, 'l\'assenza si scrive nel log');
    assert.match(lines[0], /assente.*regola precedente/);

    fs.writeFileSync(file, JSON.stringify({ articles: [{ id: 'a', reason: 'x' }, { id: 'b', reason: 'y' }] }));
    assert.deepEqual([...readLegacyFallbackBodyArticleIds({ file, log })], ['a', 'b']);
    assert.equal(lines.length, 1);

    const bads = [
      '{}',
      '{"articles":[{"id":"a"}]}',
      '{"articles":[{"id":"a","reason":"x"},{"id":"a","reason":"y"}]}',
      // id non canonici: non combacerebbero con nessun articolo e toglierebbero pagine vive
      '{"articles":[{"id":"a b","reason":"x"}]}',
      '{"articles":[{"id":" a","reason":"x"}]}',
      '{"articles":[{"id":"a ","reason":"x"}]}',
      '{"articles":[{"id":"A","reason":"x"}]}',
      '{"articles":[{"id":"a_b","reason":"x"}]}',
      '{"articles":[{"id":"a/b","reason":"x"}]}',
    ];
    for (const bad of bads) {
      fs.writeFileSync(file, bad);
      assert.throws(() => readLegacyFallbackBodyArticleIds({ file, log }), bad);
    }
    fs.writeFileSync(file, '{"articles":[{"id":"permesso-g-2026","reason":"x"}]}');
    assert.deepEqual([...readLegacyFallbackBodyArticleIds({ file, log })], ['permesso-g-2026'], 'id canonico con cifre e trattini');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('elenco legacy: un articolo dell\'elenco senza corpo ha le pagine in 4 lingue, uno fuori elenco solo l\'IT', () => {
  const { urlSlugs, hasBody } = fixture([
    { id: 'completo' },
    { id: 'legacy', bodies: [] },
    { id: 'orfano', bodies: [] },
  ]);
  const legacy = new Set(['legacy']);
  for (const locale of LOCALES) {
    assert.equal(articleHasLocalePage('legacy', locale, urlSlugs, hasBody, legacy), true, `legacy ${locale}`);
    assert.equal(articleHasLocalePage('completo', locale, urlSlugs, hasBody, legacy), true, `completo ${locale}`);
    assert.equal(articleHasLocalePage('orfano', locale, urlSlugs, hasBody, legacy), locale === 'it', `orfano ${locale}`);
  }
  // L'elenco non presta uno slug che non c'e'.
  const row = { legacy: { it: 'l-it' } };
  assert.equal(articleHasLocalePage('legacy', 'de', row, hasBody, legacy), false);
  assert.equal(isArticleLocalePageEmitted('slug', false, true, true), true);
  assert.equal(isArticleLocalePageEmitted('slug', false, true), false);
});

test('elenco legacy: file ASSENTE (engine di main) = regola precedente: senza corpo in nessuna lingua resta lo slug, in 4 lingue', () => {
  const { urlSlugs, hasBody } = fixture([
    { id: 'completo' },
    { id: 'parziale', bodies: ['it', 'en'] },
    { id: 'senza-corpo', bodies: [] },
  ]);
  // `null` e' cio' che restituisce il lettore quando il file manca.
  for (const locale of LOCALES) {
    assert.equal(articleHasLocalePage('senza-corpo', locale, urlSlugs, hasBody, null), true, `senza corpo ${locale}`);
    assert.equal(articleHasLocalePage('completo', locale, urlSlugs, hasBody, null), true, `completo ${locale}`);
  }
  // Un articolo con almeno un corpo e' giudicato lingua per lingua anche senza elenco.
  assert.equal(articleHasLocalePage('parziale', 'en', urlSlugs, hasBody, null), true);
  assert.equal(articleHasLocalePage('parziale', 'de', urlSlugs, hasBody, null), false);
  assert.equal(articleHasLocalePage('parziale', 'fr', urlSlugs, hasBody, null), false);
  // L'elenco PRESENTE senza quell'id: solo l'IT (la regola dell'engine con l'elenco).
  for (const locale of LOCALES) {
    assert.equal(articleHasLocalePage('senza-corpo', locale, urlSlugs, hasBody, new Set()), locale === 'it', `elenco senza l'id ${locale}`);
  }
  // Mai uno slug che non c'e'.
  assert.equal(articleHasLocalePage('senza-corpo', 'de', { 'senza-corpo': { it: 'x' } }, hasBody, null), false);
});

test('elenco legacy: file assente, la sitemap annuncia le 4 lingue dell\'articolo senza corpo; file presente senza l\'id, solo l\'IT', () => {
  const rows = [{ id: 'completo' }, { id: 'senza-corpo', bodies: [] }];
  const { urlSlugs, hasBody } = fixture(rows);
  const entries = rows.map(({ id }) => ({ id, date: '2026-12-01' }));
  const countsFor = (legacyIds) => buildFamilySectionSitemap({
    section: 'canton-ti', entries, slugMap: urlSlugs, meta: {}, pageSize: 20,
    hasLocalePage: (id, locale) => articleHasLocalePage(id, locale, urlSlugs, hasBody, legacyIds),
  }).articleLocaleCounts;
  assert.deepEqual(countsFor(null), { it: 2, en: 2, de: 2, fr: 2 }, 'file assente: pagine in 4 lingue');
  assert.deepEqual(countsFor(new Set(['altro'])), { it: 2, en: 1, de: 1, fr: 1 }, 'file presente senza l\'id: solo IT');
});

test('elenco legacy: la sitemap annuncia le 4 lingue del legacy e solo l\'IT di un articolo fuori elenco', () => {
  const rows = [{ id: 'completo' }, { id: 'legacy', bodies: [] }, { id: 'orfano', bodies: [] }];
  const { urlSlugs, hasBody } = fixture(rows);
  const legacy = new Set(['legacy']);
  const entries = rows.map(({ id }) => ({ id, date: '2026-12-01' }));
  const hasLocalePage = (id, locale) => articleHasLocalePage(id, locale, urlSlugs, hasBody, legacy);
  const family = buildFamilySectionSitemap({ section: 'canton-ti', entries, slugMap: urlSlugs, meta: {}, pageSize: 20, hasLocalePage });
  assert.deepEqual(family.articleLocaleCounts, { it: 3, en: 2, de: 2, fr: 2 });
  const historic = buildSitemap(entries, 'frontaliere', urlSlugs, {}, new Set(), {}, hasLocalePage).xml;
  const blockOf = (id) => historic.match(/<url>[\s\S]*?<\/url>/g).find((b) => b.includes(`it-${id}/`));
  assert.equal(alternatesOf(blockOf('legacy')).length, 5);
  assert.deepEqual(alternatesOf(blockOf('orfano')).map((row) => row.split(' ')[0]), ['it', 'x-default']);
});

test("elenco legacy: il file del checkout, quando c'e', e' l'elenco dei 3 articoli; senza, il lettore da' null", () => {
  const logged = [];
  const ids = readLegacyFallbackBodyArticleIds({ log: (line) => logged.push(line) });
  if (fs.existsSync(LEGACY_FALLBACK_BODY_ARTICLES_FILE)) {
    assert.deepEqual([...ids].sort(), [...LEGACY_IDS].sort());
    assert.equal(logged.length, 0);
  } else {
    assert.equal(ids, null, 'su main prima del lockstep il file manca: nessun elenco, vale la regola precedente');
    assert.equal(logged.length, 1);
  }
});

test('elenco legacy: i 3 id esistono nel registro e non hanno corpo (dati reali, se il checkout ha content/)', (t) => {
  const registry = path.join(ROOT, 'content', 'blog-articles-data.ts');
  const bodyRoot = path.join(ROOT, 'content', 'blog-body');
  const real = fs.existsSync(registry) && fs.existsSync(path.join(bodyRoot, 'it'))
    && fs.readdirSync(path.join(bodyRoot, 'it')).length > 1000;
  if (!real) {
    t.skip('checkout sparse senza content/: il controllo sui dati reali gira dove il corpus c\'e\'');
    return;
  }
  const source = fs.readFileSync(registry, 'utf8');
  for (const id of LEGACY_IDS) {
    assert.ok(source.includes(`'${id}'`), `${id} nel registro`);
    for (const locale of LOCALES) {
      assert.ok(!fs.existsSync(path.join(bodyRoot, locale, `${id}.ts`)), `${id} ha un corpo ${locale}: va tolto dall'elenco`);
    }
  }
});
