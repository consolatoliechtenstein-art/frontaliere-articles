/**
 * I lettori a valle di una riga parziale (decisione 17). `node --test`.
 *
 * Un articolo pubblicato con le lingue verificate ha la riga della mappa slug,
 * il meta e il body SENZA la lingua mancante. Qui si prova, per ogni lettore del
 * corpus che la vede, che non ci sia errore, che non esista una URL ne' un
 * hreflang di quella lingua e che le altre lingue restino intatte. Fixture
 * inventate: nessun test legge Firestore, Remote Config o la produzione.
 *
 * REGOLA UNICA (`isArticleLocalePageEmitted` di corpus-sections.mjs): la lingua
 * esiste se la riga ha lo slug e, fuori da `it`, se esiste il body. Nessun
 * lettore ne ha una propria.
 *
 * LETTORI ESAMINATI e come sono provati:
 *   build-api, API dei body ........ emitArticleBodyApi + verifyArticleBodyApiOnDisk
 *   build-api, sitemap e hreflang .. publishedArticleLocales (la stessa base di
 *                                    sitemap-blog e delle news candidates)
 *   build-api, archivio per lingua . archivePagesByLocale / archivePageLocs
 *   gate «ogni lingua ha meta» ..... validateLocaleMetadata (corpus-floors)
 *   fast-publish-article ........... expectedLocaleArticleIds + cablaggio del passo
 *   publish-section-pages .......... articleReleasePages / archiveReleasePages
 *   riconciliatore e gate di accensione  cablaggio sulla stessa regola
 *   retire-article ................. esecuzione vera su un albero minimo
 *   RSS e ticker ................... NON girano qui: li emette l'engine, che arriva
 *                                    col lockstep (PR #170). I test che leggono la
 *                                    riga con il parser dell'engine si saltano,
 *                                    con la ragione, finche' l'engine del corpus
 *                                    non accetta la riga parziale.
 */
import './lib/stdout-off-runner-pipe.mjs'; // stdout e' la pipe dei frame di node:test (issue 1819)
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  emitArticleBodyApi,
  verifyArticleBodyApiOnDisk,
} from '../../scripts/lib/article-body-api.mjs';
import { publishedArticleLocales } from '../../scripts/lib/build-sitemap.mjs';
import {
  archivePageLocs,
  archivePagesByLocale,
  archiveSlugsForLocale,
  articleHasLocalePage,
  articleRowHasLocale,
  createBodyPresence,
} from '../../scripts/lib/corpus-sections.mjs';
import { validateLocaleMetadata } from '../../scripts/lib/corpus-floors.mjs';
import { readRetiredIds } from '../../scripts/lib/merge-content-registry-conflict.mjs';
import {
  parseSlugRowLocales,
  retiredSlugLocales,
  retiredSlugsProblem,
} from '../../scripts/lib/retired-article-slugs.mjs';
import { expectedLocaleArticleIds } from '../../scripts/ci/expected-locale-articles.mjs';
import { articleReleasePages, archiveReleasePages } from '../../scripts/publish-section-pages.mjs';
import { parseArticleUrlSlugs } from '../../engine/shared/articleReaderSource.mjs';
import { buildSectionFeeds, RSS_SECTIONS } from '../../engine/rssFeeds.mjs';
import { relativeImportClosure } from './lib/reachable-source.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const LOCALES = ['it', 'en', 'de', 'fr'];
const require = createRequire(import.meta.url);

const PARTIAL = 'bonus-mobilita-cantone-esempio';
const COMPLETE = 'articolo-completo-esempio';

/** Riga parziale (senza `de`) e riga completa, nel formato dei registri generati. */
const SLUG_SOURCE = `export const BLOG_SLUGS: Record<string, PartialArticleSlugs> = {
  '${COMPLETE}': { it: '${COMPLETE}', en: 'complete-article-example', de: 'vollstaendiger-artikel-beispiel', fr: 'article-complet-exemple' },
  '${PARTIAL}': { it: '${PARTIAL}', en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple' },
};
export const BLOG_SLUG_FALLBACK_REASONS = {
};
`;

/**
 * L'engine del corpus e' un mirror: finche' il lockstep (PR #170) non e' su main
 * il suo parser rifiuta la riga parziale («incomplete locale map»). I test che
 * leggono la riga con quel parser si saltano con la ragione, e non riportano un
 * verde finto: dopo il lockstep girano da soli.
 */
const ENGINE_READS_PARTIAL_ROWS = (() => {
  try {
    parseArticleUrlSlugs(SLUG_SOURCE, 'BLOG_SLUGS');
    return true;
  } catch {
    return false;
  }
})();
const needsLockstepEngine = ENGINE_READS_PARTIAL_ROWS
  ? {}
  : { skip: 'blocked: l\'engine del corpus non legge ancora la riga parziale (lockstep, PR #170)' };

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-readers-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function put(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const metaFor = (id, title) => ({
  [`blog.article.${id}.title`]: title,
  [`blog.article.${id}.excerpt`]: `Estratto inventato di ${id}.`,
  [`blog.article.${id}.imageAlt`]: 'Immagine inventata.',
});

const bodyFor = (id) => [
  'const articleBody = {',
  `  'blog.article.${id}.body1': 'Primo paragrafo inventato.',`,
  `  'blog.article.${id}.body2': 'Secondo paragrafo inventato.',`,
  `  'blog.article.${id}.body3': 'Terzo paragrafo inventato.',`,
  '};',
].join('\n');

/** Albero di corpus minimo: registro IT+EN+FR del parziale, tutte e quattro per il completo. */
function corpusFixture(root, { partialHasDeBody = false } = {}) {
  for (const locale of LOCALES) {
    const meta = {
      ...metaFor(COMPLETE, `Titolo completo ${locale}`),
      ...(locale === 'de' ? {} : metaFor(PARTIAL, `Titolo parziale ${locale}`)),
    };
    const lines = Object.entries(meta).map(([key, value]) => `  '${key}': ${JSON.stringify(value)},`);
    put(root, `content/blog-meta-${locale}.ts`, `const meta = {\n${lines.join('\n')}\n};\nexport default meta;\n`);
    put(root, `content/blog-body/${locale}/${COMPLETE}.ts`, bodyFor(COMPLETE));
    if (locale !== 'de' || partialHasDeBody) put(root, `content/blog-body/${locale}/${PARTIAL}.ts`, bodyFor(PARTIAL));
  }
  put(root, 'content/routerBlogData.ts', SLUG_SOURCE);
  put(root, 'content/blog-articles-data.ts', [
    'export const RAW_ARTICLES = [',
    `  {\n    id: '${COMPLETE}',\n    category: 'news',\n    date: '2026-12-01',\n  },`,
    `  {\n    id: '${PARTIAL}',\n    category: 'news',\n    date: '2026-12-05',\n  },`,
    '];',
    '',
  ].join('\n'));
}

// ── build-api: API dei body ────────────────────────────────────────────────

test('API dei body: la lingua mancante e\' una voce «missing», le altre lingue sono intatte e il gate su disco passa', () => withTmp((root) => {
  corpusFixture(root);
  const outDir = path.join(root, 'out');
  const sections = [{ section: 'frontaliere', bodyDir: 'content/blog-body' }];
  const registries = { frontaliere: [{ id: COMPLETE }, { id: PARTIAL }] };
  const publicSections = new Set(['frontaliere']);
  const metaBySectionLocale = {
    frontaliere: Object.fromEntries(LOCALES.map((locale) => [locale, {
      ...metaFor(COMPLETE, `Titolo completo ${locale}`),
      ...(locale === 'de' ? {} : metaFor(PARTIAL, `Titolo parziale ${locale}`)),
    }])),
  };
  const emitted = emitArticleBodyApi({ root, outDir, locales: LOCALES, sections, registries, publicSections, metaBySectionLocale });
  assert.deepEqual(emitted.totals, { expected: 8, available: 7, missing: 1, quarantined: 0 });

  const index = (locale) => JSON.parse(fs.readFileSync(path.join(outDir, `bodies/frontaliere/${locale}/index.json`), 'utf8'));
  assert.equal(index('de').entries[PARTIAL].status, 'missing');
  assert.equal(index('de').entries[COMPLETE].status, 'available', 'l\'articolo completo ha il suo de');
  for (const locale of ['it', 'en', 'fr']) assert.equal(index(locale).entries[PARTIAL].status, 'available', locale);
  assert.equal(fs.existsSync(path.join(outDir, `bodies/frontaliere/de/${PARTIAL}.json`)), false, 'nessun payload de per l\'articolo parziale');

  const verified = verifyArticleBodyApiOnDisk({
    outDir, root, capability: emitted.capability, sections, registries, publicSections, locales: LOCALES,
  });
  assert.deepEqual(verified.totals, emitted.totals);
}));

// ── build-api: sitemap, news candidates, hreflang ──────────────────────────

test('lingue pubblicate di una riga parziale: nessuna URL ne\' hreflang de, le altre intatte', () => {
  const slugMap = {
    [COMPLETE]: { it: COMPLETE, en: 'complete-article-example', de: 'vollstaendiger-artikel-beispiel', fr: 'article-complet-exemple' },
    [PARTIAL]: { it: PARTIAL, en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple' },
  };
  const paths = { it: '/articoli-frontaliere/', en: '/en/cross-border-articles/', de: '/de/grenzgaenger-artikel/', fr: '/fr/articles-frontalier/' };
  // Il predicato dice «corpo presente» ovunque: e' la sola riga slug a togliere de.
  const everyPage = () => true;
  const partial = publishedArticleLocales({ id: PARTIAL }, paths, slugMap, new Set(), {}, everyPage);
  assert.deepEqual(partial.map(({ locale }) => locale), ['it', 'en', 'fr']);
  assert.ok(partial.every(({ prefix, slug }) => !prefix.includes('/de/') && slug !== undefined));
  const complete = publishedArticleLocales({ id: COMPLETE }, paths, slugMap, new Set(), {}, everyPage);
  assert.deepEqual(complete.map(({ locale }) => locale), LOCALES, 'l\'articolo completo non cambia');
});

// ── build-api: archivio per lingua ─────────────────────────────────────────

test('archivio: una lingua che perde articoli parziali scende di pagina e non annuncia la page-N che non esiste', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const urlSlugs = Object.fromEntries(ids.map((id) => [id, { it: id, en: `${id}-en`, de: `${id}-de`, fr: `${id}-fr` }]));
  delete urlSlugs.e.de;
  const hasBody = (locale, id) => !(locale === 'de' && id === 'e');
  const pages = archivePagesByLocale({ union: ids, urlSlugs, locales: LOCALES, pageSize: 2, hasBody });
  assert.deepEqual(pages, { it: 3, en: 3, de: 2, fr: 3 });
  const locs = archivePageLocs(pages, (locale) => `/${locale}/archivio/`);
  assert.equal(locs.filter(({ locale }) => locale === 'de').length, 2);
  assert.ok(!locs.some(({ locale, page }) => locale === 'de' && page === 3));
  assert.equal(archiveSlugsForLocale(ids, urlSlugs, 'de', hasBody).has('e'), false);
  assert.equal(archiveSlugsForLocale(ids, urlSlugs, 'en', hasBody).has('e'), true);
});

test('la regola vale per il body: slug senza body non e\' una pagina, slug+body si', () => {
  const row = { it: 'x', en: 'x-en' };
  assert.equal(articleHasLocalePage('x', 'en', { x: row }, (locale) => locale !== 'en'), false);
  assert.equal(articleHasLocalePage('x', 'en', { x: row }, () => true), true);
  assert.equal(articleHasLocalePage('x', 'de', { x: row }, () => true), false);
  assert.equal(articleHasLocalePage('senza-riga', 'de', { x: row }, () => false), true, 'senza riga resta incluso, come prima');
  // Per chi non ha i corpi sotto mano basta lo slug (il body nasce con lui).
  assert.equal(articleRowHasLocale(row, 'en'), true);
  assert.equal(articleRowHasLocale(row, 'de'), false);
  assert.equal(articleRowHasLocale(undefined, 'de'), true);
});

// ── gate «ogni lingua ha meta» ─────────────────────────────────────────────

test('validateLocaleMetadata: il meta mancante di una lingua assente non e\' un file troncato', needsLockstepEngine, () => withTmp((root) => {
  corpusFixture(root);
  assert.doesNotThrow(() => validateLocaleMetadata(root, 'frontaliere', new Set([COMPLETE, PARTIAL])));
}));

test('validateLocaleMetadata: resta un difetto il meta mancante con slug e body, di un articolo completo e dell\'italiano', needsLockstepEngine, () => withTmp((root) => {
  // De ha slug e body ma non il meta: e' un file incompleto, non una lingua assente.
  corpusFixture(root, { partialHasDeBody: true });
  put(root, 'content/routerBlogData.ts', SLUG_SOURCE.replace(
    `fr: 'bonus-mobilite-canton-exemple' }`,
    `de: 'mobilitaetsbonus-beispielkanton', fr: 'bonus-mobilite-canton-exemple' }`,
  ));
  assert.throws(
    () => validateLocaleMetadata(root, 'frontaliere', new Set([COMPLETE, PARTIAL])),
    (error) => error.code === 'INCOMPLETE_CORPUS' && new RegExp(`blog-meta-de.*${PARTIAL}`, 's').test(error.message),
  );
  // Un articolo con la riga completa a cui manca il meta de.
  withTmp((other) => {
    corpusFixture(other);
    const metaDe = fs.readFileSync(path.join(other, 'content/blog-meta-de.ts'), 'utf8')
      .split('\n').filter((line) => !line.includes(COMPLETE)).join('\n');
    fs.writeFileSync(path.join(other, 'content/blog-meta-de.ts'), `${metaDe}\n// ${PARTIAL}\n`);
    assert.throws(
      () => validateLocaleMetadata(other, 'frontaliere', new Set([COMPLETE, PARTIAL])),
      (error) => error.code === 'INCOMPLETE_CORPUS' && error.message.includes(COMPLETE),
    );
  });
  // L'italiano non ha eccezioni.
  withTmp((other) => {
    corpusFixture(other);
    const metaIt = fs.readFileSync(path.join(other, 'content/blog-meta-it.ts'), 'utf8')
      .split('\n').filter((line) => !line.includes(PARTIAL)).join('\n');
    fs.writeFileSync(path.join(other, 'content/blog-meta-it.ts'), `${metaIt}\n// ${PARTIAL}\n`);
    assert.throws(
      () => validateLocaleMetadata(other, 'frontaliere', new Set([COMPLETE, PARTIAL])),
      (error) => error.code === 'INCOMPLETE_CORPUS' && error.message.includes('blog-meta-it'),
    );
  });
}));

// ── fast-publish-article ───────────────────────────────────────────────────

test('fast-publish: l\'atteso per lingua viene dal sorgente, e l\'articolo parziale non ha la pagina de', needsLockstepEngine, () => withTmp((root) => {
  corpusFixture(root);
  const expected = expectedLocaleArticleIds({ root, section: 'frontaliere', ids: [PARTIAL, COMPLETE, PARTIAL] });
  assert.deepEqual(expected.it, [COMPLETE, PARTIAL].sort());
  assert.deepEqual(expected.en, [COMPLETE, PARTIAL].sort());
  assert.deepEqual(expected.fr, [COMPLETE, PARTIAL].sort());
  assert.deepEqual(expected.de, [COMPLETE], 'nessuna pagina de per l\'articolo parziale');

  // Stesso albero con il body de scritto ma senza slug: la lingua non esiste.
  corpusFixture(root, { partialHasDeBody: true });
  assert.deepEqual(expectedLocaleArticleIds({ root, section: 'frontaliere', ids: [PARTIAL] }).de, []);

  // Slug de in riga ma corpo de mancante: l'atteso lo conserva, cosi' il gate lo ferma.
  corpusFixture(root);
  fs.rmSync(path.join(root, 'content/blog-body/de', `${COMPLETE}.ts`));
  assert.deepEqual(
    expectedLocaleArticleIds({ root, section: 'frontaliere', ids: [COMPLETE] }).de,
    [COMPLETE],
    'un corpo mancante con lo slug in riga resta un errore, non esce dall\'atteso',
  );
}));

test('fast-publish-article.yml: il passo di validazione non pretende le quattro lingue per ogni id', () => {
  const workflow = read('.github/workflows/fast-publish-article.yml');
  const step = workflow.slice(workflow.indexOf('- name: Validate what was rendered'), workflow.indexOf('# Nessuna pagina pu'));
  assert.ok(step.length > 0, 'ancora del passo sparita: l\'asserzione sarebbe vuota');
  assert.match(step, /node scripts\/ci\/expected-locale-articles\.mjs/);
  assert.match(step, /loc_expected_ids/);
  assert.match(step, /expected \$loc_count paths for \$loc_expected_ids/);
  // Il confronto per lingua non usa piu' il conteggio globale degli id pubblicati.
  assert.doesNotMatch(step, /-ne "\$article_count"/);
  assert.doesNotMatch(step, /"\$article_ids" != "\$expected_ids"/);
  // L'italiano deve avere comunque TUTTI gli id pubblicati: il gate non si allenta dove non serve.
  assert.match(step, /\[ "\$loc" = "it" \] && \[ "\$loc_expected_ids" != "\$expected_ids" \]/);
  assert.match(workflow, /- 'scripts\/ci\/expected-locale-articles\.mjs'/, 'il nuovo script e\' fra i path del workflow');
});

test('fast-publish: il redirect di slug non scatta per la lingua aggiunta dalla ripresa', () => {
  const source = read('scripts/publish-article-fast.mjs');
  // Slug vecchio assente (lingua che prima non c'era): nessun redirect.
  assert.match(source, /if \(!oldSlug \|\| !newSlug \|\| oldSlug === newSlug\) continue;/);
});

// ── publish-section-pages ──────────────────────────────────────────────────

test('release delle pagine articolo: una riga parziale non annuncia la URL ripiegata sull\'id', () => {
  const slugs = {
    [COMPLETE]: { it: COMPLETE, en: 'complete-en', de: 'vollstaendig-de', fr: 'complet-fr' },
    [PARTIAL]: { it: PARTIAL, en: 'mobility-en', fr: 'mobilite-fr' },
  };
  const pages = articleReleasePages('canton-ti', { ids: [COMPLETE, PARTIAL], slugs });
  const partial = pages.filter((page) => page.id === PARTIAL);
  assert.deepEqual(partial.map((page) => page.locale), ['it', 'en', 'fr']);
  assert.ok(partial.every((page) => !page.canonicalPath.startsWith('/de/')));
  assert.equal(pages.filter((page) => page.id === COMPLETE).length, 4, 'l\'articolo completo non cambia');
  // Un articolo senza riga resta sull'id, come sempre.
  const unlisted = articleReleasePages('canton-ti', { ids: ['senza-riga'], slugs: {} });
  assert.deepEqual(unlisted.map((page) => page.locale), LOCALES);
});

test('release dell\'archivio: pagine per lingua, sia dalle pagine articolo sia dai sorgenti in git', needsLockstepEngine, () => {
  // 101 articoli = 2 pagine da 100; il 101-esimo non ha il de: de scende a 1 pagina.
  const ids = Array.from({ length: 101 }, (_, index) => `articolo-${index}`);
  const slugs = Object.fromEntries(ids.map((id) => [id, { it: id, en: `${id}-en`, de: `${id}-de`, fr: `${id}-fr` }]));
  delete slugs['articolo-100'].de;
  const fromPages = archiveReleasePages('canton-ti', articleReleasePages('canton-ti', { ids, slugs }));
  const countFor = (pages, prefix) => pages.filter((page) => page.edgeKey.includes(prefix)).length;
  const slugSource = `export const CANTON_SLUGS: Record<string, PartialArticleSlugs> = {\n${ids.map((id) => {
    const row = slugs[id];
    return `  '${id}': { it: '${row.it}', en: '${row.en}'${row.de ? `, de: '${row.de}'` : ''}, fr: '${row.fr}' },`;
  }).join('\n')}\n};\n`;
  const metaSource = ids.map((id) => `  'blog.article.${id}.title': 'T',`).join('\n');
  const fromSources = archiveReleasePages('canton-ti', { metaSource, slugSource, slugConst: 'CANTON_SLUGS' });
  for (const pages of [fromPages, fromSources]) {
    assert.equal(pages.length, 7, 'it 2 + en 2 + fr 2 + de 1');
    assert.equal(pages.filter((page) => /\/de\//.test(page.edgeKey) && /page-2/.test(page.edgeKey)).length, 0, 'nessuna page-2 de');
    assert.ok(countFor(pages, '/en/') >= 2);
  }
});

test('riconciliatore e gate di accensione usano la stessa regola della riga', () => {
  const reconcile = read('scripts/reconcile-section-pages.mjs');
  assert.match(reconcile, /slugs\?\.\[id\] && !Object\.prototype\.hasOwnProperty\.call\(slugs\[id\], locale\)/);
  const autoLive = read('scripts/ci/auto-live-canton-sections.mjs');
  assert.match(autoLive, /!slugs\[id\] \|\| !slugs\[id\]\.it/, 'solo l\'italiano e\' obbligatorio nella riga');
  assert.match(autoLive, /\.filter\(\(locale\) => articleRowHasLocale\(slugs\[id\], locale\)\)/);
  assert.match(autoLive, /archivePageCount\(root, core, own, locale\)/);
});

// ── retire-article ─────────────────────────────────────────────────────────

test('slug di un ritirato: it obbligatoria, le altre facoltative ma sane', () => {
  assert.deepEqual(parseSlugRowLocales(" it: 'a', en: 'a-en', fr: 'a-fr' "), { it: 'a', en: 'a-en', fr: 'a-fr' });
  assert.equal(retiredSlugsProblem({ it: 'a', en: 'a-en', fr: 'a-fr' }), null);
  assert.equal(retiredSlugsProblem({ it: 'a', en: 'a-en', de: 'a-de', fr: 'a-fr' }), null);
  assert.match(retiredSlugsProblem({ en: 'a-en' }), /^\.it /);
  assert.match(retiredSlugsProblem({ it: 'a', de: '' }), /^\.de /);
  assert.match(retiredSlugsProblem({ it: 'a', de: 7 }), /^\.de /);
  assert.match(retiredSlugsProblem([]), /oggetto/);
  assert.deepEqual(retiredSlugLocales({ it: 'a', fr: 'a-fr', de: '  ' }), ['it', 'fr']);
});

test('il lettore delle tombstone accetta quella di un articolo parziale e rifiuta un record rovinato', () => withTmp((root) => {
  const entry = (slugs) => ({
    id: PARTIAL, section: 'frontaliere', winnerId: COMPLETE, winnerSection: 'frontaliere',
    retiredOn: '2026-12-06', duplicateOf: [], slugs,
  });
  const writeLedger = (slugs) => put(root, 'data/retired-articles.json', JSON.stringify({ retired: [entry(slugs)] }));
  writeLedger({ it: PARTIAL, en: 'mobility-en', fr: 'mobilite-fr' });
  assert.deepEqual([...readRetiredIds(root)], [PARTIAL]);
  writeLedger({ en: 'mobility-en' });
  assert.throws(() => readRetiredIds(root), /slugs\.it deve essere una stringa non vuota/);
  writeLedger({ it: PARTIAL, de: '' });
  assert.throws(() => readRetiredIds(root), /slugs\.de deve essere una stringa non vuota/);
}));

test('retire-article su un articolo con la riga parziale: ritira, conserva solo gli slug esistenti e non tocca il vincitore', () => withTmp((root) => {
  for (const file of relativeImportClosure(path.join(REPO, 'scripts/retire-article.mjs'))) {
    const rel = path.relative(REPO, file);
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.cpSync(file, path.join(root, rel));
  }
  for (const data of ['canton-sections.json', 'localized-toponyms.json', 'canton-url-slugs.json']) {
    put(root, `generator/data/${data}`, fs.readFileSync(path.join(REPO, 'generator/data', data), 'utf8'));
  }
  const row = (id) => `  {\n    id: '${id}',\n    category: 'news',\n    date: '2026-10-01',\n    image: '/images/blog/${id}.webp',\n  },\n`;
  put(root, 'content/swiss-articles-data.ts', `export const RAW_SWISS_ARTICLES = [\n${row('ritirata-ch')}${row('vincitore-ch')}];\n`);
  put(root, 'content/blog-articles-data.ts', 'export const RAW_ARTICLES = [\n];\n');
  put(root, 'content/routerSwissData.ts', [
    'export const SWISS_SLUGS = {',
    "  'ritirata-ch': { it: 'ritirata-ch', en: 'retired-ch', fr: 'retiree-ch' },",
    "  'vincitore-ch': { it: 'vincitore-ch', en: 'winner-ch', de: 'gewinner-ch', fr: 'gagnant-ch' },",
    '};',
    'export const SWISS_SLUG_FALLBACK_REASONS = {',
    '};',
    '',
  ].join('\n'));
  for (const locale of LOCALES) {
    put(root, `content/blog-meta-ch-${locale}.ts`, [
      'const meta = {',
      ...(locale === 'de' ? [] : ["  'blog.article.ritirata-ch.title': 'Ritirata',"]),
      "  'blog.article.vincitore-ch.title': 'Vincitore',",
      '};',
      'export default meta;',
      '',
    ].join('\n'));
  }
  // Il body de della ritirata non esiste: il ritiro cancella solo quelli che ci sono.
  for (const locale of ['it', 'en', 'fr']) put(root, `content/blog-body-ch/${locale}/ritirata-ch.ts`, 'export default "";\n');
  put(root, 'data/blog-images-used.json', '{}');
  for (const key of ['ritirata-ch', 'vincitore-ch']) {
    put(root, `public/images/blog/${key}.webp`, 'RIFF');
    put(root, `public/images/blog/thumbnails/${key}-480w.webp`, 'RIFF');
  }
  put(root, 'public/data/journalist-image-catalog.json', '[]\n');

  const result = spawnSync(process.execPath, [path.join(root, 'scripts/retire-article.mjs'), 'ritirata-ch', '--winner', 'vincitore-ch'], {
    cwd: root,
    encoding: 'utf8',
    // L'albero temporaneo non e' sotto node_modules: il compilatore fissato si indica.
    env: { ...process.env, ARTICLE_SOURCE_TYPESCRIPT: process.env.ARTICLE_SOURCE_TYPESCRIPT || require.resolve('typescript') },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /non ha lo slug/);
  const ledger = JSON.parse(fs.readFileSync(path.join(root, 'data/retired-articles.json'), 'utf8'));
  assert.deepEqual(ledger.retired.map((entry) => entry.id), ['ritirata-ch']);
  assert.deepEqual(ledger.retired[0].slugs, { it: 'ritirata-ch', en: 'retired-ch', fr: 'retiree-ch' }, 'nessuno slug de inventato');
  assert.ok(!fs.existsSync(path.join(root, 'content/blog-body-ch/it/ritirata-ch.ts')));
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'content/routerSwissData.ts'), 'utf8'), /ritirata-ch/);
  assert.match(fs.readFileSync(path.join(root, 'content/routerSwissData.ts'), 'utf8'), /gewinner-ch/, 'la riga del vincitore resta intatta');
  assert.deepEqual([...readRetiredIds(root)], ['ritirata-ch']);
}));

test('retire-article e il lettore delle tombstone usano lo stesso modulo, senza un\'altra regola', () => {
  for (const file of ['scripts/retire-article.mjs', 'scripts/lib/merge-content-registry-conflict.mjs']) {
    const source = read(file);
    assert.match(source, /retired-article-slugs\.mjs/, `${file} usa il modulo condiviso`);
    assert.doesNotMatch(source, /for \(const locale of \[?'it', 'en', 'de', 'fr'\]/, `${file}: nessun ciclo sulle quattro lingue per gli slug`);
  }
});

// ── lettori che l'engine del lockstep porta (RSS, ticker) ───────────────────

test('RSS: l\'articolo parziale e\' nei feed delle lingue pubblicate e in nessun feed de, con le altre lingue intatte', needsLockstepEngine, () => {
  const section = RSS_SECTIONS.find((candidate) => candidate.id === 'frontaliere');
  const seoFile = path.join('services/seo', section.seoFiles[0]);
  const seo = (id) => `  'blog-${id}': {\n    "headline": "Titolo ${id}",\n    "description": "Descrizione ${id}",\n    "datePublished": "2026-12-05T00:00:00.000Z",\n    "articleSection": "Notizie",\n  },\n`;
  const files = new Map([
    [seoFile, `export default {\n${seo(COMPLETE)}${seo(PARTIAL)}};\n`],
    [section.slugFile, SLUG_SOURCE],
  ]);
  const fakeFs = {
    existsSync: (file) => files.has(file),
    readFileSync: (file) => {
      if (!files.has(file)) throw new Error(`ENOENT: ${file}`);
      return files.get(file);
    },
    readdirSync: () => [],
  };
  const { feeds } = buildSectionFeeds({
    fs: fakeFs, path, rootDir: '', section, registry: [], repairSerpSnippet: (text) => text,
  });
  const feed = new Map(feeds);
  const items = (locale) => (feed.get(section.feedFile(locale)).match(/<item>/g) ?? []).length;
  assert.equal(items('it'), 2);
  assert.equal(items('en'), 2);
  assert.equal(items('fr'), 2);
  assert.equal(items('de'), 1, 'solo l\'articolo completo');
  const de = feed.get(section.feedFile('de'));
  assert.match(de, /vollstaendiger-artikel-beispiel/);
  assert.doesNotMatch(de, new RegExp(PARTIAL), 'nemmeno l\'id grezzo come ripiego');
  assert.match(feed.get(section.feedFile('en')), /mobility-bonus-example-canton/);
  assert.match(feed.get(section.feedFile('fr')), /bonus-mobilite-canton-exemple/);
});

test('ticker: l\'articolo parziale non entra nel payload, che porta una slug per lingua', needsLockstepEngine, async () => {
  const { isArticleLocaleEmitted } = await import('../../engine/shared/articleReaderSource.mjs');
  // Il filtro e' quello dell'engine del lockstep: tutte le lingue del ticker devono avere la pagina.
  const ticker = read('engine/newsTickerDataPlugin.ts');
  assert.match(ticker, /HUB_LOCALES\.every\(\(locale\) => isArticleLocaleEmitted\(urlSlugs\[article\.id\], locale, article\.id, bodyIds\)\)/);
  const bodyIds = { it: new Set([PARTIAL]), en: new Set([PARTIAL]), de: new Set(), fr: new Set([PARTIAL]) };
  const row = { it: PARTIAL, en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple' };
  assert.equal(LOCALES.every((locale) => isArticleLocaleEmitted(row, locale, PARTIAL, bodyIds)), false);
  // Il corpus passa all'engine dove stanno i body e non ha un filtro suo.
  const buildApi = read('scripts/build-api.mjs');
  assert.match(buildApi, /bodyDir: 'content\/blog-body'/);
  assert.match(buildApi, /computeTickerArticles\(fs, path, ROOT, ARTICLES, \{/);
  assert.doesNotMatch(buildApi, /slugFallback/);
});

test('ripresa: la lingua aggiunta dichiara kind=language-added e non e\' un nuovo articolo', () => {
  const createArticle = read('generator/scripts/create-article.mjs');
  const resume = createArticle.slice(createArticle.indexOf('PARTIAL_RESUME_ADDED'));
  assert.ok(resume.length > 0, 'ancora sparita: l\'asserzione sarebbe vuota');
  const block = resume.slice(0, resume.indexOf('finalizeRunReport(\'generated\')'));
  assert.match(block, /appendFileSync\(ghOutput, `kind=language-added\\n`\)/);
  assert.match(block, /RUN_REPORT\.article\.kind = 'language-added'/);
  // I passi di annuncio non esistono nel corpus: nessun workflow legge gli output dell'articolo.
  for (const name of fs.readdirSync(path.join(REPO, '.github/workflows')).filter((file) => file.startsWith('generate-article'))) {
    assert.doesNotMatch(read(`.github/workflows/${name}`), /outputs\.(article_url|article_title|article_id|source_url)/, name);
  }
});
