/**
 * Giro della review 10:12Z della pubblicazione parziale (decisione 17). `node --test`.
 *
 * Classe: ogni PRODUCER che legge slug, titoli o meta per lingua tratta un articolo
 * con lingue mancanti come «presente nelle sole lingue disponibili» (stessa regola
 * `articleRowHasLocale` degli altri lettori), mai come un articolo da scartare.
 * Qui: hub cantonali e fast-publish-section. Piu' le tre domande: campi sconosciuti
 * e calendario incoerente nel normalizer dei record, e il tentativo consumato
 * dell'ultima lingua. Gli esempi sono inventati.
 */
import './lib/stdout-off-runner-pipe.mjs'; // stdout e' la pipe dei frame di node:test (issue 1819)
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { activeCorpusCoreEntries, sectionSourceSurfaces } from '../../scripts/lib/corpus-sections.mjs';
import { articlePublishPlan } from '../../scripts/ci/fast-publish-section.mjs';
import { cantonSectionProfile } from '../scripts/lib/canton-section-profile.mjs';
import {
  articleHasHubLocale,
  curatedEntry,
  filterUniqueCuratedCandidates,
  keywordTopicScore,
  loadSectionArticles,
} from '../scripts/lib/canton-hubs/articles.mjs';
import { buildHubFile } from '../scripts/lib/canton-hubs/build.mjs';
import { HUB_LOCALES } from '../scripts/lib/canton-hubs/format.mjs';
import {
  PARTIAL_RESUME_TTL_MS,
  buildPartialResumeRecord,
  normalizePartialResumeRecord,
} from '../scripts/lib/partial-translation-publish.mjs';
import { parseArticleUrlSlugs } from '../../engine/shared/articleReaderSource.mjs';
import { missingPendingTranslationFields } from '../scripts/lib/pending-article-translations.mjs';
import { planPartialPublish, stripLocalesFromArticle } from '../scripts/lib/partial-translation-publish.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = fs.readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const NOW = Date.parse('2026-10-05T09:00:00.000Z');
const NO_DATASETS = Object.freeze({ fuel: null, events: null, borderWait: null, roadEvents: null, notices: null, services: null, tax: null, pensions: null });
// L'engine del corpus e' un mirror: finche' il lockstep (PR #170) non e' su main il suo
// parser rifiuta la riga parziale. I test che la leggono si saltano con la ragione.
const ENGINE_READS_PARTIAL_ROWS = (() => {
  try {
    parseArticleUrlSlugs("const SLUGS = {\n  'x': { it: 'x', en: 'x-en' },\n};", 'SLUGS');
    return true;
  } catch {
    return false;
  }
})();
const needsLockstepEngine = ENGINE_READS_PARTIAL_ROWS
  ? {}
  : { skip: 'blocked: l\'engine del corpus non legge ancora la riga parziale (lockstep, PR #170)' };
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-review-f-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const TAG = { it: '', en: ' (EN)', de: ' (DE)', fr: ' (FR)' };
const ts = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Una sezione cantonale con articoli inventati; `missing` toglie lingue a un articolo. */
function writeSection(root, articles) {
  const src = sectionSourceSurfaces('canton-ti');
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  const date = (days) => new Date(NOW - days * 86_400_000).toISOString();
  write(src.registryFile, `export const ARTICLES = [\n${articles.map((a) => `  {\n    id: '${a.id}',\n    category: 'novita',\n    date: '${date(a.days)}',\n  },`).join('\n')}\n];\n`);
  write(src.slugFile, `const ${src.slugExport}: Record<string, Record<string, string>> = {\n${articles.map((a) => {
    const fields = HUB_LOCALES.filter((l) => !(a.missing ?? []).includes(l))
      .map((l) => `${l}: '${l === 'it' ? a.id : `${a.id}-${l}`}'`).join(', ');
    return `  '${a.id}': { ${fields} },`;
  }).join('\n')}\n};\n`);
  for (const locale of HUB_LOCALES) {
    write(src.metaFile(locale), `const meta: Record<string, string> = {\n${articles
      .filter((a) => !(a.missing ?? []).includes(locale))
      .map((a) => `  'blog.article.${a.id}.title': ${ts(a.title + TAG[locale])},\n  'blog.article.${a.id}.excerpt': ${ts(a.excerpt + TAG[locale])},`).join('\n')}\n};\nexport default meta;\n`);
  }
}

const FULL = { id: 'ti-bonus-pendolari', title: 'Bonus pendolari in Ticino: imposte e dichiarazione', excerpt: 'Una guida inventata al bonus per chi si sposta ogni giorno.', days: 2 };
const FULL2 = { id: 'ti-orari-treni', title: 'Orari dei treni verso il Ticino: novita', excerpt: 'Gli orari inventati dei treni per chi viaggia ogni giorno.', days: 3 };
const PARTIAL = { id: 'ti-festival-estate', title: 'Festival dell\'estate: concerti ed eventi', excerpt: 'Il programma inventato di concerti ed eventi in piazza.', days: 1, missing: ['de'] };

function hubInputs(curated, latest = []) {
  return {
    section: 'canton-ti',
    topic: 'eventi',
    profile: cantonSectionProfile('canton-ti'),
    datasets: NO_DATASETS,
    curated,
    latestCantonArticles: latest,
    config: readJson('generator/data/canton-hub-topics.json'),
    catalogue: readJson('generator/data/canton-hub-links.json'),
    cantonUrlSlugs: readJson('generator/data/canton-url-slugs.json'),
    nowMs: NOW,
  };
}

// ── Hub cantonali ───────────────────────────────────────────────────────────

test('hub: un articolo a 3 lingue su 4 resta nei dati, nelle sole 3 lingue', needsLockstepEngine, () => withTmp((root) => {
  writeSection(root, [FULL, PARTIAL]);
  const articles = loadSectionArticles(root, 'canton-ti');
  assert.deepEqual(articles.map((a) => a.id).sort(), [FULL.id, PARTIAL.id].sort());
  const partial = articles.find((a) => a.id === PARTIAL.id);
  assert.deepEqual(Object.keys(partial.slug), ['it', 'en', 'fr']);
  assert.deepEqual(Object.keys(partial.title), ['it', 'en', 'fr']);
  assert.deepEqual(Object.keys(partial.excerpt), ['it', 'en', 'fr']);
  assert.equal(articleHasHubLocale(partial, 'de'), false);
  assert.equal(articleHasHubLocale(partial, 'fr'), true);

  const { file } = buildHubFile(hubInputs(articles.filter((a) => a.id === FULL.id || a.id === PARTIAL.id), []));
  for (const locale of ['it', 'en', 'fr']) {
    const urls = file.locales[locale].curatedArticles.map((a) => a.url);
    assert.ok(urls.some((url) => url.endsWith(`/${locale === 'it' ? PARTIAL.id : `${PARTIAL.id}-${locale}`}/`)), `${locale}: l'articolo parziale c'e'`);
  }
  const de = file.locales.de;
  assert.equal(de.curatedArticles.some((a) => a.url.includes(PARTIAL.id)), false, 'de: nessuna voce per la lingua mancante');
  assert.equal(de.latestCantonArticles.some((a) => a.url.includes(PARTIAL.id)), false);
  assert.ok(de.curatedArticles.some((a) => a.url.includes(FULL.id)), 'de: l\'articolo completo resta');
  assert.equal(JSON.stringify(file).includes('undefined'), false);
  // Anche le card «ultime dal cantone» seguono la stessa regola.
  const latest = buildHubFile(hubInputs([], articles.filter((a) => a.id === PARTIAL.id || a.id === FULL.id))).file;
  assert.equal(latest.locales.de.latestCantonArticles.some((a) => a.url.includes(PARTIAL.id)), false);
  assert.equal(latest.locales.fr.latestCantonArticles.some((a) => a.url.includes(PARTIAL.id)), true);
}));

test('hub: una lingua con slug ma senza titolo resta un difetto e l\'articolo si scarta, come prima', () => withTmp((root) => {
  writeSection(root, [FULL]);
  const src = sectionSourceSurfaces('canton-ti');
  const file = path.join(root, src.metaFile('de'));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/ {2}'blog\.article\.[^\n]*title[^\n]*\n/u, ''));
  assert.deepEqual(loadSectionArticles(root, 'canton-ti'), []);
}));

test('hub: i selettori leggono solo le lingue che l\'articolo ha', () => {
  const partial = {
    id: 'x', section: 'canton-ti', date: '2026-10-04T00:00:00.000Z', category: 'novita', cantons: ['TI'], quality: null,
    title: { it: 'Titolo it', en: 'Title en', fr: 'Titre fr' },
    excerpt: { it: 'Estratto', en: 'Excerpt', fr: 'Extrait' },
    slug: { it: 'x', en: 'x-en', fr: 'x-fr' },
  };
  const config = { terms: { it: ['titolo'], en: ['title'], de: ['titel'], fr: ['titre'] } };
  assert.doesNotThrow(() => keywordTopicScore(partial, config));
  assert.ok(keywordTopicScore(partial, config).titleHit);
  const kept = filterUniqueCuratedCandidates([{ article: partial }, { article: { ...partial, id: 'y', title: { ...partial.title, it: 'Altro titolo' } } }]);
  assert.equal(kept.length, 1, 'gli stessi URL nelle 3 lingue sono lo stesso articolo');
  assert.equal(curatedEntry(partial, 'fr').url.endsWith('/x-fr/'), true);
});

test('hub: l\'output di un articolo completo e\' identico a prima (confronto byte per byte)', () => withTmp((root) => {
  writeSection(root, [FULL, FULL2]);
  const [article, second] = loadSectionArticles(root, 'canton-ti').sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(Object.keys(article.slug), ['it', 'en', 'de', 'fr']);
  assert.deepEqual(Object.keys(article.title), ['it', 'en', 'de', 'fr']);
  const { file } = buildHubFile(hubInputs([article], [second]));
  // Impronte prodotte con articles.mjs, links.mjs e build.mjs di 2d8ad143c0 sulla stessa fixture.
  assert.equal(sha([article, second]), GOLDEN.article);
  assert.equal(sha(file), GOLDEN.hub);
}));

// Impronte misurate con articles.mjs e build.mjs di 2d8ad143c0 sulla stessa fixture completa.
const GOLDEN = { article: 'a0df2e6555897f5001a747e5492e5feded0de61f73bb7a21a7daeeda39b16788', hub: '2572de37067360b09457d2425af57a62f269de412c05848b45c4837492e7a524' };

// ── fast-publish-section: riga slug parziale ────────────────────────────────

test('fast-publish-section: la riga slug di un articolo parziale non ferma il piano, e la lingua aggiunta lo risveglia', () => {
  const registry = "export const ARTICLES = [{ id: 'alpha' }, { id: 'beta' }];\n";
  const slugs = (betaRow) => `const BLOG_SLUGS = {\n  'alpha': { it: 'alpha-it', en: 'alpha-en', de: 'alpha-de', fr: 'alpha-fr' },\n  'beta': { ${betaRow} },\n};\n`;
  const plan = (previousRow, currentRow) => {
    const previous = new Map([['content/blog-articles-data.ts', registry], ['content/routerBlogData.ts', slugs(previousRow)]]);
    const current = new Map([['content/blog-articles-data.ts', registry], ['content/routerBlogData.ts', slugs(currentRow)]]);
    return articlePublishPlan(['content/routerBlogData.ts'], activeCorpusCoreEntries(), {
      served: 'shard',
      articleIdsForSection: () => new Set(['alpha', 'beta']),
      readPreviousSource: (rel) => previous.get(rel) ?? null,
      readCurrentSource: (rel) => current.get(rel) ?? null,
    });
  };
  const partial = "it: 'beta-it', en: 'beta-en', fr: 'beta-fr'";
  const complete = "it: 'beta-it', en: 'beta-en', de: 'beta-de', fr: 'beta-fr'";
  assert.deepEqual(plan(partial, partial), [], 'una riga parziale invariata non cambia nulla');
  assert.deepEqual(plan(partial, complete), [{ section: 'frontaliere', ids: ['beta'], bootstrap: false }], 'la ripresa che aggiunge de risveglia l\'articolo');
  assert.deepEqual(plan(complete, complete.replace('beta-it', 'beta-nuovo')), [{ section: 'frontaliere', ids: ['beta'], bootstrap: false }]);
  assert.throws(() => plan("en: 'beta-en'", "en: 'beta-en'"), /senza it/u, 'l\'italiano resta obbligatorio');
});

// ── Normalizer del record ───────────────────────────────────────────────────

function validRecord() {
  const data = {
    id: 'bonus-mobilita-cantone-esempio',
    slugs: { it: 'bonus-mobilita-cantone-esempio' },
    content: {
      it: { title: 'Bonus', excerpt: 'Una guida inventata.', body1: 'Il bonus aiuta chi si sposta.', faq: [{ q: 'Chi?', a: 'Chi lavora.' }] },
      en: { title: 'Bonus', excerpt: 'An invented guide.', body1: 'The bonus helps commuters.', faq: [{ q: 'Who?', a: 'Workers.' }] },
    },
  };
  const missing = missingPendingTranslationFields(data);
  const plan = planPartialPublish(data, missing);
  stripLocalesFromArticle(data, plan.missingLocales);
  return buildPartialResumeRecord({
    section: 'frontaliere',
    articleId: data.id,
    missingLocales: plan.missingLocales,
    missingFields: missing,
    attemptsSpent: 3,
    draft: { schema: 1, section: 'frontaliere', articleId: data.id, data },
    now: new Date('2026-12-06T08:00:00.000Z'),
  });
}

test('un campo mancante che nessun descrittore conosce respinge il record alla lettura', () => {
  const record = validRecord();
  assert.doesNotThrow(() => normalizePartialResumeRecord(record, 'frontaliere'));
  assert.throws(
    () => normalizePartialResumeRecord({ ...record, missingFields: [...record.missingFields, 'de.campo-inventato'] }, 'frontaliere'),
    /unknown field 'de\.campo-inventato'/u,
  );
  assert.throws(
    () => normalizePartialResumeRecord({ ...record, missingFields: ['de.faq[9].q'] }, 'frontaliere'),
    /unknown field/u,
  );
});

test('un calendario incoerente con TTL e backoff respinge il record', () => {
  const record = validRecord();
  const created = Date.parse(record.createdAt);
  const iso = (ms) => new Date(ms).toISOString();
  assert.doesNotThrow(() => normalizePartialResumeRecord({ ...record, expiresAt: iso(created + PARTIAL_RESUME_TTL_MS + 30_000) }, 'frontaliere'), 'tolleranza di un minuto');
  assert.throws(() => normalizePartialResumeRecord({ ...record, expiresAt: iso(created + PARTIAL_RESUME_TTL_MS + 3_600_000) }, 'frontaliere'), /expiresAt outside the 7-day window/u);
  assert.throws(() => normalizePartialResumeRecord({ ...record, expiresAt: iso(created - 1000) }, 'frontaliere'), /expiresAt outside/u);
  assert.throws(() => normalizePartialResumeRecord({ ...record, nextAttemptAt: iso(created - 3_600_000) }, 'frontaliere'), /nextAttemptAt before its creation/u);
});

// ── Tentativo consumato dell'ultima lingua ──────────────────────────────────

test('create-article: il record dell\'ultima lingua si elimina solo dopo lo staging riuscito', () => {
  const stage = CREATE_ARTICLE.indexOf('PARTIAL_RESUME_ADDED section=');
  const staging = CREATE_ARTICLE.lastIndexOf('execSync(`git add -A -- ${resolveGitAddPaths(PROJECT_ROOT, staged).join(\' \')}`', stage);
  const remove = CREATE_ARTICLE.indexOf('removePartialResumeRecord(PARTIAL_RESUME_DIR, claimedRecord.articleId);', staging);
  assert.ok(staging > 0 && remove > staging && remove < stage, 'prima lo staging, poi l\'eliminazione, poi l\'eliminazione in stage');
  // Nel ramo precedente allo staging l'eliminazione non c'e' piu'.
  const before = CREATE_ARTICLE.slice(CREATE_ARTICLE.lastIndexOf('if (outcome.added.length > 0) {', staging), staging);
  assert.doesNotMatch(before, /removePartialResumeRecord\(PARTIAL_RESUME_DIR, claimedRecord\.articleId\)/u);
});
