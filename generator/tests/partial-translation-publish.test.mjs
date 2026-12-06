/**
 * Pubblicazione parziale delle traduzioni (decisione 17). `node --test`.
 *
 * Al terzo tentativo fallito di una bozza si pubblica l'IT con le lingue
 * verificate; la lingua mancante non ha slug, body, meta, pagina ne' hreflang
 * finche' una ripresa la completa o scade. Gli esempi sono inventati: nessun
 * test legge o scrive Firestore, Remote Config o la produzione.
 *
 * ── COSA PINNA ─────────────────────────────────────────────────────────────
 *   · l'interruttore (default spento = comportamento di oggi) e la sua mappa RC;
 *   · il piano: terzo tentativo con IT, EN e FR verificate e DE mancante;
 *     IT da solo quando non c'e' altro; niente senza italiano;
 *   · lo strip: nessuna traccia della lingua tolta (slug, contenuto, alt, marker);
 *   · il record di ripresa: scrittura idempotente, backoff 1h/6h/24h/giorno,
 *     scadenza a 7 giorni, tetto ai tentativi, ripresa del primo record dovuto;
 *   · «aggiungi lingua»: la riga slug ESISTENTE si aggiorna, idempotente;
 *   · i lettori della riga parziale: parser slug, unicita' dei candidati,
 *     sitemap (nessuna URL `/de/`, nessun hreflang `de`), REVERSE_* senza
 *     la chiave «undefined»;
 *   · la completezza dei body (`missing-file` ammesso SOLO per la lingua
 *     dichiarata nel record) e il recovery dei tentativi dei run falliti;
 *   · il cablaggio in `create-article.mjs`, che non e' importabile da un test
 *     (rete al primo import): ordine delle operazioni e assenza di scorciatoie.
 */
import './lib/stdout-off-runner-pipe.mjs'; // stdout e' la pipe dei frame di node:test (issue 1819)
import '../../host/cantonSectionsBootstrap.mjs'; // insieme attivo D22 prima di ogni import che usa l'engine
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  PARTIAL_RESUME_BACKOFF_MS,
  PARTIAL_RESUME_DAILY_MS,
  PARTIAL_RESUME_MAX_ATTEMPTS,
  PARTIAL_RESUME_TTL_MS,
  PARTIAL_TRANSLATION_PUBLISH_ENV,
  addLocaleToSlugRow,
  articleLocales,
  buildPartialResumeRecord,
  claimPartialResumeAttempt,
  contentByPublishedLocale,
  listPartialResumeRecords,
  missingLocalesOf,
  normalizePartialResumeRecord,
  partialResumeDelayMs,
  partialResumeDirFor,
  partialResumeFilePath,
  partialResumeStatus,
  partialTranslationPublishEnabled,
  planPartialPublish,
  readSlugRow,
  removePartialResumeRecord,
  resolvePartialResumeCandidate,
  stripLocalesFromArticle,
  updatePartialResumeRecord,
  writePartialResumeRecord,
} from '../scripts/lib/partial-translation-publish.mjs';
import { missingPendingTranslationFields } from '../scripts/lib/pending-article-translations.mjs';
import {
  assertLocalizedSlugCandidateUnique,
  parseLocalizedArticleSlugMap,
} from '../../scripts/lib/article-slug-uniqueness.mjs';
import { buildSitemap } from '../../scripts/lib/build-sitemap.mjs';
import { inspectBlogLocaleCompleteness } from '../../scripts/ci/check-blog-locale-completeness.mjs';
import {
  capturePendingTranslationRecovery,
  restorePendingTranslationRecovery,
} from '../../scripts/ci/pending-translation-recovery.mjs';
import { RC_TO_ENV, EXPECTED_ABSENT_RC_KEYS } from '../scripts/load-rc-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = fs.readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const HOUR = 60 * 60_000;
const T0 = new Date('2026-12-06T08:00:00.000Z');
const at = (offsetMs) => new Date(T0.getTime() + offsetMs);

/** Articolo inventato: IT piu' EN e FR verificate, DE mancante. */
function fixtureArticle() {
  return {
    id: 'bonus-mobilita-cantone-esempio',
    slugs: { it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', de: 'mobilitaetsbonus-beispielkanton', fr: 'bonus-mobilite-canton-exemple' },
    imageAlt: { it: 'Una strada', en: 'A road', de: 'Eine Strasse', fr: 'Une route' },
    content: {
      it: {
        title: 'Bonus mobilita nel cantone di esempio',
        excerpt: 'Una guida inventata al bonus per chi si sposta ogni giorno.',
        body1: 'Il bonus mobilita aiuta chi percorre ogni giorno lo stesso tragitto verso il luogo di lavoro.',
        faq: [{ q: 'Chi ha diritto al bonus?', a: 'Chi lavora nel cantone e si sposta ogni giorno.' }],
      },
      en: {
        title: 'Mobility bonus in the example canton',
        excerpt: 'An invented guide to the bonus for people who commute every day.',
        body1: 'The mobility bonus helps people who travel the same route to their workplace every day.',
        faq: [{ q: 'Who is entitled to the bonus?', a: 'People who work in the canton and commute every day.' }],
      },
      de: {
        title: 'Bonus mobilita nel cantone di esempio',
        excerpt: 'Una guida inventata al bonus per chi si sposta ogni giorno.',
      },
      fr: {
        title: 'Bonus de mobilité dans le canton exemple',
        excerpt: 'Un guide inventé sur le bonus pour ceux qui se déplacent chaque jour.',
        body1: 'Le bonus de mobilité aide les personnes qui parcourent chaque jour le même trajet vers leur lieu de travail.',
        faq: [{ q: 'Qui a droit au bonus ?', a: 'Les personnes qui travaillent dans le canton et se déplacent chaque jour.' }],
      },
    },
  };
}

function fixtureDraft(data, section = 'frontaliere') {
  return {
    schema: 1,
    section,
    articleId: data.id,
    sourceUrl: 'https://example.test/bonus-mobilita',
    sourceContext: { source: 'example.test' },
    pageContent: 'Testo di fonte inventato.',
    sourceDate: '2026-12-05',
    sourceTitle: 'Titolo di fonte inventato',
    data,
    attempts: 1,
    missingFields: ['de.body1'],
    createdAt: T0.toISOString(),
    updatedAt: T0.toISOString(),
    verifiedAt: T0.toISOString(),
  };
}

function fixtureRecord({ section = 'frontaliere', now = T0 } = {}) {
  const data = fixtureArticle();
  const missingFields = missingPendingTranslationFields(data);
  const plan = planPartialPublish(data, missingFields);
  stripLocalesFromArticle(data, plan.missingLocales);
  return buildPartialResumeRecord({
    section,
    articleId: data.id,
    missingLocales: plan.missingLocales,
    missingFields,
    attemptsSpent: 3,
    draft: fixtureDraft(structuredClone(data), section),
    now,
  });
}

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-publish-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── Interruttore ───────────────────────────────────────────────────────────

test('l\'interruttore e\' spento di default e si accende solo con un valore esplicito', () => {
  assert.equal(PARTIAL_TRANSLATION_PUBLISH_ENV, 'PARTIAL_TRANSLATION_PUBLISH');
  assert.equal(partialTranslationPublishEnabled({}), false);
  assert.equal(partialTranslationPublishEnabled(undefined), partialTranslationPublishEnabled(process.env));
  for (const off of ['', '0', 'false', 'off', 'no', 'maybe', ' ']) {
    assert.equal(partialTranslationPublishEnabled({ [PARTIAL_TRANSLATION_PUBLISH_ENV]: off }), false, off);
  }
  for (const on of ['1', 'true', 'TRUE', 'on', 'yes', ' 1 ']) {
    assert.equal(partialTranslationPublishEnabled({ [PARTIAL_TRANSLATION_PUBLISH_ENV]: on }), true, on);
  }
});

test('il parametro Remote Config e\' nella mappa del loader, con default «assente = spento»', () => {
  assert.deepEqual(RC_TO_ENV.PARTIAL_TRANSLATION_PUBLISH, ['PARTIAL_TRANSLATION_PUBLISH']);
  assert.ok(EXPECTED_ABSENT_RC_KEYS.has('PARTIAL_TRANSLATION_PUBLISH'));
});

// ── Piano e strip ──────────────────────────────────────────────────────────

test('terzo tentativo con IT, EN e FR verificate e DE mancante: si pubblica senza DE', () => {
  const data = fixtureArticle();
  const missing = missingPendingTranslationFields(data);
  assert.ok(missing.length > 0 && missing.every((key) => key.startsWith('de.')), missing.join(','));
  const plan = planPartialPublish(data, missing);
  assert.deepEqual(plan, { ok: true, reason: null, missingLocales: ['de'], publishedLocales: ['it', 'en', 'fr'] });

  stripLocalesFromArticle(data, plan.missingLocales);
  assert.deepEqual(articleLocales(data), ['it', 'en', 'fr']);
  assert.equal('de' in data.content, false);
  assert.equal('de' in data.slugs, false);
  assert.equal('de' in data.imageAlt, false);
  assert.deepEqual(Object.keys(contentByPublishedLocale(data)), ['en', 'fr']);
  // Il marker non entra nei JSON serializzati (bozza, record, sidecar).
  assert.equal(Object.keys(data).includes('_partialLocales'), false);
  assert.equal(JSON.stringify(data).includes('_partialLocales'), false);
  // E senza la lingua tolta l'articolo non risulta piu' incompleto.
  assert.deepEqual(missingPendingTranslationFields(data, { excludeLocales: data._partialLocales }), []);
});

test('se passa solo l\'IT si pubblica l\'IT da solo; senza italiano non si pubblica niente', () => {
  const data = fixtureArticle();
  const allMissing = missingPendingTranslationFields({ ...data, content: { it: data.content.it } });
  const plan = planPartialPublish(data, allMissing);
  assert.deepEqual(plan.missingLocales, ['en', 'de', 'fr']);
  assert.deepEqual(plan.publishedLocales, ['it']);
  stripLocalesFromArticle(data, plan.missingLocales);
  assert.deepEqual(articleLocales(data), ['it']);
  assert.deepEqual(contentByPublishedLocale(data), {});

  assert.equal(planPartialPublish({ content: {} }, ['de.title']).ok, false);
  assert.equal(planPartialPublish(fixtureArticle(), []).reason, 'nothing-missing');
  assert.deepEqual(missingLocalesOf(['fr.faq[0].q', 'de.body2', 'xx.title', 'it.title']), ['de', 'fr']);
});

test('lo strip toglie anche i marker di body in attesa e i fallback di slug della lingua', () => {
  const data = fixtureArticle();
  Object.defineProperty(data, '_pendingBodyTranslations', {
    value: [{ locale: 'de', field: 'body1' }, { locale: 'fr', field: 'body2' }],
    configurable: true, writable: true, enumerable: false,
  });
  data._slugI18nFallbacks = [{ locale: 'de', source: 'it-slug' }, { locale: 'fr', source: 'it-slug' }];
  stripLocalesFromArticle(data, ['de']);
  assert.deepEqual(data._pendingBodyTranslations, [{ locale: 'fr', field: 'body2' }]);
  assert.deepEqual(data._slugI18nFallbacks, [{ locale: 'fr', source: 'it-slug' }]);
  // Idempotente: togliere di nuovo la stessa lingua non cambia niente.
  stripLocalesFromArticle(data, ['de']);
  assert.deepEqual(articleLocales(data), ['it', 'en', 'fr']);
});

// ── Record di ripresa: scrittura, backoff, scadenza ────────────────────────

test('il record si scrive una sola volta per articolo (run ripetuta senza doppioni)', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'data/sections/frontaliere/partial-publish-resume');
  const record = fixtureRecord();
  const first = writePartialResumeRecord(dir, 'frontaliere', record);
  assert.equal(first.written, true);
  const before = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  // La stessa pubblicazione ripetuta, anche con tempi diversi, non riscrive il file.
  const again = writePartialResumeRecord(dir, 'frontaliere', { ...record, nextAttemptAt: at(99 * HOUR).toISOString() });
  assert.equal(again.written, false);
  assert.equal(fs.readdirSync(dir).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'), before);
  assert.equal(again.record.nextAttemptAt, record.nextAttemptAt);
  assert.deepEqual(listPartialResumeRecords(dir, 'frontaliere').map((entry) => entry.articleId), [record.articleId]);
  assert.deepEqual(listPartialResumeRecords(path.join(tmp, 'assente'), 'frontaliere'), []);
  assert.equal(removePartialResumeRecord(dir, record.articleId), true);
  assert.equal(removePartialResumeRecord(dir, record.articleId), false);
}));

test('il record porta articolo, lingue, campi, tentativi, nextAttemptAt e expiresAt a +7 giorni', () => {
  const record = fixtureRecord();
  assert.equal(record.articleId, 'bonus-mobilita-cantone-esempio');
  assert.deepEqual(record.missingLocales, ['de']);
  assert.ok(record.missingFields.includes('de.body1'));
  assert.equal(record.attempts, 0);
  assert.equal(record.attemptsSpent, 3);
  assert.equal(Date.parse(record.nextAttemptAt) - T0.getTime(), HOUR);
  assert.equal(Date.parse(record.expiresAt) - T0.getTime(), PARTIAL_RESUME_TTL_MS);
  assert.equal(PARTIAL_RESUME_TTL_MS, 7 * 24 * HOUR);
  assert.equal('de' in record.draft.data.content, false, 'la bozza del record non porta la lingua mancante');
  assert.throws(() => normalizePartialResumeRecord({ ...record, section: 'svizzera' }, 'frontaliere'), /invalid article id or section/);
  assert.throws(() => normalizePartialResumeRecord({ ...record, missingLocales: [] }, 'frontaliere'), /no missing locale/);
  assert.throws(() => normalizePartialResumeRecord({ ...record, attempts: -1 }, 'frontaliere'), /invalid attempts/);
  assert.throws(() => normalizePartialResumeRecord({ ...record, draft: null }, 'frontaliere'), /verified draft/);
});

test('backoff: 1 h, 6 h, 24 h, poi uno al giorno; mai prima della scadenza', () => {
  assert.deepEqual(PARTIAL_RESUME_BACKOFF_MS, [HOUR, 6 * HOUR, 24 * HOUR]);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(partialResumeDelayMs), [HOUR, 6 * HOUR, 24 * HOUR, PARTIAL_RESUME_DAILY_MS, PARTIAL_RESUME_DAILY_MS, PARTIAL_RESUME_DAILY_MS]);

  let record = fixtureRecord();
  assert.equal(partialResumeStatus(record, at(0)), 'waiting');
  assert.equal(partialResumeStatus(record, at(HOUR - 1)), 'waiting');
  assert.equal(claimPartialResumeAttempt(record, at(HOUR - 1)), null, 'prima del tempo non si consuma un tentativo');
  assert.equal(partialResumeStatus(record, at(HOUR)), 'due');

  // Tentativo 1 a +1 h: il successivo e' a +6 h da li'.
  record = claimPartialResumeAttempt(record, at(HOUR));
  assert.equal(record.attempts, 1);
  assert.equal(Date.parse(record.nextAttemptAt) - at(HOUR).getTime(), 6 * HOUR);
  assert.equal(partialResumeStatus(record, at(HOUR + 6 * HOUR - 1)), 'waiting');
  // Tentativo 2, poi 24 h, poi 24 h.
  record = claimPartialResumeAttempt(record, at(7 * HOUR));
  assert.equal(Date.parse(record.nextAttemptAt) - at(7 * HOUR).getTime(), 24 * HOUR);
  record = claimPartialResumeAttempt(record, at(31 * HOUR));
  assert.equal(record.attempts, 3);
  assert.equal(Date.parse(record.nextAttemptAt) - at(31 * HOUR).getTime(), PARTIAL_RESUME_DAILY_MS);
  record = claimPartialResumeAttempt(record, at(55 * HOUR));
  assert.equal(record.attempts, 4);
});

test('scadenza a 7 giorni e tetto ai tentativi: il record si chiude, non si riprende all\'infinito', () => {
  const record = fixtureRecord();
  assert.equal(partialResumeStatus(record, at(PARTIAL_RESUME_TTL_MS - 1)), 'due');
  assert.equal(partialResumeStatus(record, at(PARTIAL_RESUME_TTL_MS)), 'expired');
  assert.equal(claimPartialResumeAttempt(record, at(PARTIAL_RESUME_TTL_MS)), null);
  const exhausted = { ...record, attempts: PARTIAL_RESUME_MAX_ATTEMPTS };
  assert.equal(partialResumeStatus(exhausted, at(2 * HOUR)), 'expired');
  // Simulazione completa: ogni tentativo fallisce, si riprova solo quando e' dovuto.
  let current = record;
  let now = HOUR;
  const attemptTimes = [];
  while (now < PARTIAL_RESUME_TTL_MS + 48 * HOUR) {
    if (partialResumeStatus(current, at(now)) === 'due') {
      current = claimPartialResumeAttempt(current, at(now));
      attemptTimes.push(now / HOUR);
    }
    now += HOUR;
  }
  assert.ok(current.attempts <= PARTIAL_RESUME_MAX_ATTEMPTS);
  assert.deepEqual(attemptTimes.slice(0, 4), [1, 7, 31, 55]);
  assert.ok(attemptTimes.every((hours) => hours * HOUR < PARTIAL_RESUME_TTL_MS), 'nessun tentativo dopo la scadenza');
  assert.equal(partialResumeStatus(current, at(PARTIAL_RESUME_TTL_MS + HOUR)), 'expired');
});

test('la ripresa sceglie il primo record dovuto e separa quelli scaduti', () => {
  const due = fixtureRecord();
  const other = { ...fixtureRecord(), articleId: 'altro-articolo-esempio', nextAttemptAt: at(500 * HOUR).toISOString() };
  const expired = { ...fixtureRecord(), articleId: 'vecchio-articolo-esempio', expiresAt: at(HOUR).toISOString() };
  const picked = resolvePartialResumeCandidate([other, expired, due], at(2 * HOUR));
  assert.equal(picked.due.articleId, due.articleId);
  assert.deepEqual(picked.expired.map((record) => record.articleId), ['vecchio-articolo-esempio']);
  assert.equal(resolvePartialResumeCandidate([other], at(2 * HOUR)).due, null);
});

test('un record aggiornato (tentativo consumato) si riscrive e si rilegge identico', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'partial-publish-resume');
  const record = fixtureRecord();
  writePartialResumeRecord(dir, 'frontaliere', record);
  const claimed = claimPartialResumeAttempt(record, at(HOUR));
  updatePartialResumeRecord(dir, 'frontaliere', claimed);
  const [read] = listPartialResumeRecords(dir, 'frontaliere');
  assert.equal(read.attempts, 1);
  assert.equal(read.nextAttemptAt, claimed.nextAttemptAt);
  assert.equal(partialResumeDirFor('data/sections/canton-ti/pending-translation-drafts'), 'data/sections/canton-ti/partial-publish-resume');
  assert.equal(partialResumeDirFor(null), null);
}));

// ── «Aggiungi lingua»: la riga slug esistente ──────────────────────────────

const SLUG_SOURCE = `export const BLOG_SLUGS: Record<string, PartialArticleSlugs> = {
 'articolo-completo': { it: 'articolo-completo', en: 'complete-article', de: 'vollstaendiger-artikel', fr: 'article-complet' },
 'bonus-mobilita-cantone-esempio': { it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple' },
 'ultimo-articolo': { it: 'ultimo-articolo', en: 'last-article', de: 'letzter-artikel', fr: 'dernier-article' },
};
`;

test('«aggiungi lingua» aggiorna la riga ESISTENTE, nell\'ordine it/en/de/fr, senza toccare le altre', () => {
  const next = addLocaleToSlugRow(SLUG_SOURCE, 'bonus-mobilita-cantone-esempio', 'de', 'mobilitaetsbonus-beispielkanton');
  assert.match(
    next,
    /^ 'bonus-mobilita-cantone-esempio': \{ it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', de: 'mobilitaetsbonus-beispielkanton', fr: 'bonus-mobilite-canton-exemple' \},$/mu,
  );
  assert.equal(next.split('\n').length, SLUG_SOURCE.split('\n').length, 'nessuna riga aggiunta: la riga si aggiorna');
  const before = parseLocalizedArticleSlugMap(SLUG_SOURCE, 'BLOG_SLUGS');
  const after = parseLocalizedArticleSlugMap(next, 'BLOG_SLUGS');
  assert.equal(after['articolo-completo'].de, before['articolo-completo'].de);
  assert.equal(after['ultimo-articolo'].fr, before['ultimo-articolo'].fr);
  assert.equal(after['bonus-mobilita-cantone-esempio'].de, 'mobilitaetsbonus-beispielkanton');
  // Idempotente con lo stesso slug; una URL gia' pubblicata non si cambia.
  assert.equal(addLocaleToSlugRow(next, 'bonus-mobilita-cantone-esempio', 'de', 'mobilitaetsbonus-beispielkanton'), next);
  assert.throws(() => addLocaleToSlugRow(next, 'bonus-mobilita-cantone-esempio', 'de', 'altro-slug'), /already has a different de slug/);
  assert.throws(() => addLocaleToSlugRow(SLUG_SOURCE, 'articolo-assente', 'de', 'x-slug'), /no slug row/);
  assert.throws(() => addLocaleToSlugRow(SLUG_SOURCE, 'ultimo-articolo', 'de', 'Slug Non Valido'), /invalid slug/);
  assert.throws(() => addLocaleToSlugRow(SLUG_SOURCE, 'ultimo-articolo', 'it', 'x-slug'), /unsupported locale/);
  assert.deepEqual(readSlugRow(SLUG_SOURCE, 'bonus-mobilita-cantone-esempio'), {
    it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple',
  });
  assert.deepEqual(readSlugRow(SLUG_SOURCE, 'articolo-assente'), {});
});

// ── Lettori della riga parziale ────────────────────────────────────────────

test('il parser della mappa slug accetta la riga parziale (it obbligatoria) e la unicita\' resta valida', () => {
  const map = parseLocalizedArticleSlugMap(SLUG_SOURCE, 'BLOG_SLUGS');
  assert.deepEqual(Object.keys(map['bonus-mobilita-cantone-esempio']), ['it', 'en', 'fr']);
  assert.throws(
    () => parseLocalizedArticleSlugMap("export const X: Record<string, unknown> = {\n 'a': { en: 'a-en' },\n};\n", 'X'),
    /locali mancanti: it/,
  );
  // Un articolo nuovo pubblicato in parte: si verificano solo le sue lingue.
  const candidate = { id: 'nuovo-articolo-esempio', slugs: { it: 'nuovo-articolo-esempio', en: 'new-example-article' } };
  assert.doesNotThrow(() => assertLocalizedSlugCandidateUnique(SLUG_SOURCE, 'BLOG_SLUGS', candidate, { candidateLocales: ['it', 'en'] }));
  assert.throws(
    () => assertLocalizedSlugCandidateUnique(SLUG_SOURCE, 'BLOG_SLUGS', candidate, { candidateLocales: ['it', 'en', 'de'] }),
    /slug de mancante/,
  );
  // Una collisione sulla lingua pubblicata si vede anche con la riga parziale in mappa.
  assert.throws(
    () => assertLocalizedSlugCandidateUnique(
      SLUG_SOURCE, 'BLOG_SLUGS',
      { id: 'altro-id-esempio', slugs: { it: 'altro-id-esempio', en: 'mobility-bonus-example-canton' } },
      { candidateLocales: ['it', 'en'] },
    ),
    /duplicate EN slug/,
  );
});

test('build-sitemap su una riga parziale: nessuna URL /de/ e nessun hreflang de per quell\'articolo', () => {
  const slugMap = parseLocalizedArticleSlugMap(SLUG_SOURCE, 'BLOG_SLUGS');
  const entries = [
    { id: 'articolo-completo', date: '2026-12-01' },
    { id: 'bonus-mobilita-cantone-esempio', date: '2026-12-05' },
  ];
  // Il predicato dice «corpo presente» ovunque: e' la sola riga slug a togliere de.
  const { xml, count } = buildSitemap(entries, 'frontaliere', slugMap, {}, new Set(), {}, () => true);
  assert.equal(count, 2);
  // Il comportamento sull'articolo completo non cambia: ha le sue alternate de.
  assert.match(xml, /vollstaendiger-artikel/);
  const block = xml.split('<url>').find((chunk) => chunk.includes('bonus-mobilita-cantone-esempio'));
  assert.ok(block, 'l\'articolo parziale e\' in sitemap con la sua URL italiana');
  assert.doesNotMatch(block, /\/de\//);
  assert.doesNotMatch(block, /hreflang="de"/);
  assert.doesNotMatch(block, /mobilitaetsbonus/);
  assert.match(block, /hreflang="en"/);
  assert.match(block, /hreflang="fr"/);
  assert.match(block, /hreflang="it"/);
});

function stripTypesSupported() {
  try {
    execFileSync(process.execPath, ['--experimental-strip-types', '-e', 'process.exit(0)'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

for (const [file, constName, reverseName] of [
  ['content/routerBlogData.ts', 'BLOG_SLUGS', 'REVERSE_BLOG'],
  ['content/routerSwissData.ts', 'SWISS_SLUGS', 'REVERSE_SWISS'],
]) {
  test(`${reverseName}: una riga parziale non registra la rotta «undefined» e salta la lingua assente`, {
    skip: !fs.existsSync(path.join(ROOT, file)) || !stripTypesSupported() ? 'content/ o strip-types non disponibili' : false,
  }, () => withTmp((tmp) => {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(source, /PartialArticleSlugs/, `${file}: tipo con lingue facoltative`);
    const opener = new RegExp(`(export const ${constName}: Record<string, PartialArticleSlugs> = \\{\\n)`);
    assert.match(source, opener);
    const patched = source
      .replace("import type { ArticleLocale } from '../engine/siteShell';", "type ArticleLocale = 'it' | 'en' | 'de' | 'fr';")
      .replace(opener, `$1 'zz-fixture-parziale': { it: 'zz-fixture-parziale', en: 'zz-fixture-partial', fr: 'zz-fixture-partiel' },\n`);
    const target = path.join(tmp, 'router-fixture.ts');
    fs.writeFileSync(target, patched);
    const out = execFileSync(process.execPath, [
      '--experimental-strip-types', '--no-warnings', '-e',
      `import(${JSON.stringify(target)}).then((m) => console.log(JSON.stringify(m.${reverseName})))`,
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const reverse = JSON.parse(out);
    assert.equal(reverse.de['undefined'], undefined);
    assert.equal(reverse.de['null'], undefined);
    assert.equal(Object.keys(reverse.de).some((slug) => reverse.de[slug] === 'zz-fixture-parziale'), false);
    assert.equal(reverse.en['zz-fixture-partial'], 'zz-fixture-parziale');
    assert.equal(reverse.fr['zz-fixture-partiel'], 'zz-fixture-parziale');
    assert.equal(reverse.it['zz-fixture-parziale'], 'zz-fixture-parziale');
  }));
}

test('il template della mappa slug cantonale ammette righe senza en/de/fr', () => {
  const profile = fs.readFileSync(path.join(ROOT, 'generator/scripts/lib/canton-section-profile.mjs'), 'utf8');
  assert.match(profile, /Record<string, \{ it: string; en\?: string; de\?: string; fr\?: string \}>/u);
});

// ── Completezza dei body e recovery dei run falliti ────────────────────────

function bodyFile(id, text) {
  return `const b: Record<string, string> = {\n    'blog.article.${id}.body1': '${text}',\n    'blog.article.${id}.body2': '${text} due',\n    'blog.article.${id}.body3': '${text} tre',\n};\nexport default b;\n`;
}

test('completezza body: le lingue attese vengono dalla riga slug, mai da un record di ripresa', () => withTmp((tmp) => {
  const id = 'bonus-mobilita-cantone-esempio';
  const bodyDir = 'services/locales/blog-body';
  for (const [locale, text] of [
    ['it', 'Il bonus aiuta chi si sposta ogni giorno verso il lavoro'],
    ['en', 'The bonus helps people who commute every day to work'],
    ['fr', 'Le bonus aide les personnes qui se déplacent chaque jour'],
  ]) {
    fs.mkdirSync(path.join(tmp, bodyDir, locale), { recursive: true });
    fs.writeFileSync(path.join(tmp, bodyDir, locale, `${id}.ts`), bodyFile(id, text));
  }
  fs.mkdirSync(path.join(tmp, bodyDir, 'de'), { recursive: true });
  const bodyRoots = [{ rel: bodyDir, name: 'frontaliere', floorPolicy: 'family', registryFile: 'content/blog-articles-data.ts' }];
  const inspect = (extra = {}) => inspectBlogLocaleCompleteness({ root: tmp, bodyRoots, minItalianFiles: 0, minItalianFields: 0, ...extra });
  const codes = (report) => report.violations.map((violation) => `${violation.code}:${violation.locale}`);
  const writeSlugs = (row) => {
    fs.mkdirSync(path.join(tmp, 'content'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'content/routerBlogData.ts'),
      `export const BLOG_SLUGS: Record<string, { it: string; en?: string; de?: string; fr?: string }> = {\n  '${id}': { ${row} },\n};\n`);
  };

  // Riga con slug it/en/fr e senza de, NESSUN record di ripresa (scaduto o mai scritto): verde.
  writeSlugs("it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple'");
  assert.equal(fs.existsSync(path.join(tmp, 'data/sections/frontaliere/partial-publish-resume')), false);
  assert.equal(inspect().ok, true, 'senza record la lingua senza slug non richiede il body');

  // Un record di ripresa per de non cambia niente, e uno su un'ALTRA lingua non esenta de: conta solo la riga.
  const dir = path.join(tmp, 'data/sections/frontaliere/partial-publish-resume');
  writePartialResumeRecord(dir, 'frontaliere', { ...fixtureRecord(), missingLocales: ['fr'] });
  assert.equal(inspect().ok, true);
  fs.rmSync(dir, { recursive: true, force: true });

  // Con --changed-paths vale la stessa regola.
  const scoped = inspect({ changedPaths: [`${bodyDir}/it/${id}.ts`, `${bodyDir}/en/${id}.ts`, `${bodyDir}/fr/${id}.ts`] });
  assert.equal(scoped.ok, true);

  // Riga CON slug de e body de mancante: rosso, come oggi (anche con un record che lo dichiara).
  writeSlugs("it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', de: 'mobilitaetsbonus-beispiel-kanton', fr: 'bonus-mobilite-canton-exemple'");
  writePartialResumeRecord(dir, 'frontaliere', fixtureRecord());
  assert.deepEqual(codes(inspect()), ['missing-file:de']);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(codes(inspect()), ['missing-file:de']);

  // Un articolo senza riga nella mappa non e' esentato; una mappa illeggibile non esenta niente.
  fs.writeFileSync(path.join(tmp, 'content/routerBlogData.ts'), `export const BLOG_SLUGS = {\n};\n`);
  assert.deepEqual(codes(inspect()), ['missing-file:de']);
  fs.writeFileSync(path.join(tmp, 'content/routerBlogData.ts'), 'non e\' una mappa');
  assert.deepEqual(codes(inspect()), ['missing-file:de']);

  // Il file di un'altra lingua mancante (en) resta rosso anche con la riga parziale.
  writeSlugs("it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', fr: 'bonus-mobilite-canton-exemple'");
  fs.rmSync(path.join(tmp, bodyDir, 'en', `${id}.ts`));
  assert.deepEqual(codes(inspect()), ['missing-file:en']);
}));

test('completezza body: il gate non importa piu\' il record di ripresa', () => {
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/ci/check-blog-locale-completeness.mjs'), 'utf8');
  assert.doesNotMatch(gate, /partial-publish-resume|partialResumeDirFor|record\.missingLocales/u);
  assert.match(gate, /parseLocalizedArticleSlugMap\(source, surfaces\.slugExport\)/u);
});

test('il recovery dei run falliti conserva il tentativo consumato di un record GIA\' pubblicato, non i nuovi', () => withTmp((tmp) => {
  const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Test');
  const relative = 'data/sections/frontaliere/partial-publish-resume';
  const dir = path.join(tmp, relative);
  const published = fixtureRecord();
  writePartialResumeRecord(dir, 'frontaliere', published);
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');

  // Un run di ripresa consuma un tentativo, poi fallisce senza pubblicare.
  const claimed = claimPartialResumeAttempt(published, at(HOUR));
  updatePartialResumeRecord(dir, 'frontaliere', claimed);
  // E crea un record NUOVO di un articolo che il reset sta per togliere.
  const fresh = fixtureRecord();
  writePartialResumeRecord(dir, 'frontaliere', {
    ...fresh, articleId: 'articolo-nuovo-del-run-fallito', draft: { ...fresh.draft, articleId: 'articolo-nuovo-del-run-fallito' },
  });

  const checkpoint = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'partial-checkpoint-')), 'checkpoint.json');
  try {
    const count = capturePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    assert.equal(count, 1, 'solo il record gia\' in HEAD si cattura');
    git('reset', '--hard', 'HEAD', '-q');
    git('clean', '-fdq');
    assert.equal(listPartialResumeRecords(dir, 'frontaliere')[0].attempts, 0, 'il reset riporta il record a HEAD');
    const staged = restorePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    assert.ok(staged >= 1);
    const records = listPartialResumeRecords(dir, 'frontaliere');
    assert.deepEqual(records.map((record) => record.articleId), [published.articleId]);
    assert.equal(records[0].attempts, 1, 'il tentativo consumato sopravvive al reset');
    assert.equal(records[0].nextAttemptAt, claimed.nextAttemptAt);
  } finally {
    fs.rmSync(path.dirname(checkpoint), { recursive: true, force: true });
  }
}));

test('il recovery scarta SOLO il record rovinato, con un log, e gli altri conservano il backoff', () => withTmp((tmp) => {
  const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Test');
  const relative = 'data/sections/frontaliere/partial-publish-resume';
  const dir = path.join(tmp, relative);
  const first = fixtureRecord();
  const secondId = 'secondo-articolo-parziale-esempio';
  const secondBase = fixtureRecord();
  const second = { ...secondBase, articleId: secondId, draft: { ...secondBase.draft, articleId: secondId } };
  writePartialResumeRecord(dir, 'frontaliere', first);
  writePartialResumeRecord(dir, 'frontaliere', second);
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');

  // Entrambi consumano un tentativo, poi il file del secondo si rovina su disco.
  const claimedFirst = claimPartialResumeAttempt(first, at(HOUR));
  updatePartialResumeRecord(dir, 'frontaliere', claimedFirst);
  updatePartialResumeRecord(dir, 'frontaliere', claimPartialResumeAttempt(second, at(HOUR)));
  fs.writeFileSync(partialResumeFilePath(dir, secondId), '{ non e\' json');

  const warnings = [];
  const originalError = console.error;
  console.error = (...args) => { warnings.push(args.join(' ')); };
  const checkpoint = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'partial-checkpoint-')), 'checkpoint.json');
  try {
    const count = capturePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    assert.equal(count, 1, 'il record sano si cattura anche se un altro e\' rovinato');
    assert.ok(warnings.some((line) => line.includes('partial publish record') && line.includes('not saved')), 'il record scartato lascia un log');
    const snapshot = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    assert.deepEqual(snapshot.sections.frontaliere.partialResume.map((record) => record.articleId), [first.articleId]);

    // Lato restore: un record non normalizzabile nel checkpoint non trascina via gli altri.
    snapshot.sections.frontaliere.partialResume.push({ ...snapshot.sections.frontaliere.partialResume[0], articleId: 'terzo-rovinato', attempts: 'molti' });
    fs.writeFileSync(checkpoint, JSON.stringify(snapshot));
    git('reset', '--hard', 'HEAD', '-q');
    git('clean', '-fdq');
    warnings.length = 0;
    const staged = restorePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    assert.ok(staged >= 1);
    assert.ok(warnings.some((line) => line.includes('partial publish record terzo-rovinato not restored')), 'il record scartato lascia un log');
    const restored = listPartialResumeRecords(dir, 'frontaliere');
    const byId = new Map(restored.map((record) => [record.articleId, record]));
    assert.equal(byId.get(first.articleId).attempts, 1, 'il record sano conserva il tentativo consumato');
    assert.equal(byId.get(first.articleId).nextAttemptAt, claimedFirst.nextAttemptAt);
    assert.equal(byId.has('terzo-rovinato'), false);
  } finally {
    console.error = originalError;
    fs.rmSync(path.dirname(checkpoint), { recursive: true, force: true });
  }
}));

// ── Cablaggio in create-article.mjs ────────────────────────────────────────

test('create-article: la pubblicazione parziale parte solo al terzo tentativo, con l\'interruttore, mai in ripresa', () => {
  assert.match(
    CREATE_ARTICLE,
    /const partialPublishAllowed = pendingTranslationAttempt >= MAX_PENDING_TRANSLATION_ATTEMPTS\s+&& !sourceContext\?\._partialResumeRecord\s+&& partialTranslationPublishEnabled\(\);/u,
  );
  assert.match(CREATE_ARTICLE, /if \(exhausted && allowPartial && partialPublishAllowed && applyPartialPublish\(data, missingFields\)\)/u);
  // Solo i due punti dopo la traduzione possono togliere una lingua: l'errore
  // lanciato DENTRO translateArticle resta un rigetto, come prima.
  const catchBlock = CREATE_ARTICLE.slice(
    CREATE_ARTICLE.indexOf('await translateArticle(data);\n  } catch (translationError) {'),
    CREATE_ARTICLE.indexOf('const missingTranslations = missingNow();'),
  );
  assert.match(catchBlock, /rejectIncompleteTranslation\(missingFields, translationError\);/u);
  assert.doesNotMatch(catchBlock, /allowPartial/u);
  assert.match(CREATE_ARTICLE, /rejectIncompleteTranslation\(missingTranslations, null, \{ allowPartial: true \}\)/u);
  assert.match(CREATE_ARTICLE, /rejectIncompleteTranslation\(missingBeforePublish, null, \{ allowPartial: true \}\)/u);
});

test('create-article: translateArticle toglie la lingua con body in attesa PRIMA del tetto dei titoli', () => {
  const hook = CREATE_ARTICLE.indexOf('data._partialPublishAllowed === true && pendingBodyTranslations(data).length > 0');
  const assertPending = CREATE_ARTICLE.indexOf('assertNoPendingBodyTranslations(data);', hook);
  const titleCap = CREATE_ARTICLE.indexOf('Title length cap on translated locales', hook);
  assert.ok(hook > 0 && assertPending > hook && titleCap > assertPending, 'ordine: strip, assert, poi i passi che girano sulle lingue che restano');
});

test('create-article: i writer scrivono solo le lingue pubblicate e il record segue la registrazione', () => {
  const slugEntry = CREATE_ARTICLE.indexOf('const newSlugEntry = `');
  assert.match(CREATE_ARTICLE.slice(slugEntry, slugEntry + 400), /articleLocales\(data\)\.map\(\(locale\) => `\$\{locale\}: '\$\{data\.slugs\[locale\]\}'`\)/u);
  assert.match(CREATE_ARTICLE, /if \(articleLocales\(data\)\.includes\(locale\)\) modifyLocaleFile\(data, locale\);/u);
  assert.match(CREATE_ARTICLE, /\.\.\.articleLocales\(data\)\.flatMap\(\(locale\) => \[\s+`services\/locales\/\$\{SECTION\.metaPrefix\}-\$\{locale\}\.ts`/u);
  // Sitemap hreflang: mai verso una lingua senza pagina.
  assert.match(CREATE_ARTICLE, /\.\.\.\['en', 'de', 'fr'\]\s+\.filter\(\(locale\) => articleLocales\(data\)\.includes\(locale\)\)/u);
  // Il record si scrive dopo recordSourceUrl (il tema e' nel ledger) e prima dello staging.
  const ledger = CREATE_ARTICLE.indexOf('recordSourceUrl(sourceUrl, data.id, pageContent);', CREATE_ARTICLE.indexOf('beginRegisterLock(data.id, articleLocales(data));'));
  const record = CREATE_ARTICLE.indexOf('writePartialResumeRecord(PARTIAL_RESUME_DIR', ledger);
  const staging = CREATE_ARTICLE.indexOf('gitAddAll(data);', record);
  const draftRemoval = CREATE_ARTICLE.indexOf('removePendingTranslationDraft(PENDING_TRANSLATION_DIR, data.id);', staging);
  assert.ok(ledger > 0 && record > ledger && staging > record && draftRemoval > staging);
  // La rilocalizzazione degli slug non inventa mai il ripiego sull'italiano per la lingua tolta.
  assert.match(CREATE_ARTICLE, /Array\.isArray\(data\._partialLocales\) && data\._partialLocales\.includes\(locale\)\) continue;/u);
});

test('create-article: la ripresa consuma il tentativo su disco quando parte la chiamata al provider e non passa dalla pipeline di generazione', () => {
  const start = CREATE_ARTICLE.indexOf('// ── Ripresa della lingua mancante di un articolo pubblicato in parte ──');
  const draftBlock = CREATE_ARTICLE.indexOf('// A verified Italian draft has priority over a new candidate.');
  assert.ok(start > 0 && draftBlock > start);
  const block = CREATE_ARTICLE.slice(start, draftBlock);
  assert.match(block, /!DRY_RUN_SCAN && PARTIAL_RESUME_DIR && !url && partialTranslationPublishEnabled\(\)/u);
  assert.match(block, /!readSlugRow\(read\(SECTION\.slugDataFile\), due\.articleId\)\.it\) \{\s+removePartialResumeRecord\(PARTIAL_RESUME_DIR, due\.articleId\);/u, 'un articolo ritirato chiude il suo record');
  assert.match(block, /await resumePartialPublishRecord\(claimedRecord, \{\s+consumeAttempt: \(\) => updatePartialResumeRecord\(PARTIAL_RESUME_DIR, SECTION_NAME, claimedRecord\),/u);
  // Il tentativo si scrive nel momento in cui parte il provider, non al claim.
  const fnAt = CREATE_ARTICLE.indexOf('async function resumePartialPublishRecord(');
  const resumeFn = CREATE_ARTICLE.slice(fnAt, CREATE_ARTICLE.indexOf('/** Strip a string down to a URL-safe slug segment', fnAt));
  const consumeAt = resumeFn.lastIndexOf('\n  consume();\n');
  const providerAt = resumeFn.indexOf('await translateArticle(data)');
  assert.ok(consumeAt > 0 && providerAt > consumeAt, 'tentativo consumato subito prima della chiamata al provider');
  assert.match(resumeFn, /\} catch \(error\) \{\s+consume\(\);\s+throw error;/u);
  assert.doesNotMatch(block, /generateAndValidateArticle\(/u);
  assert.match(block, /removePartialResumeRecord\(PARTIAL_RESUME_DIR, record\.articleId\)/u);

  const fnStart = CREATE_ARTICLE.indexOf('async function resumePartialPublishRecord(');
  const fnEnd = CREATE_ARTICLE.indexOf('/** Strip a string down to a URL-safe slug segment', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const fn = CREATE_ARTICLE.slice(fnStart, fnEnd);
  // Niente gate d'identita' o di duplicato (l'articolo esiste gia'), niente nuova registrazione.
  for (const forbidden of ['checkForDuplicates(', 'checkSemanticNearDuplicate(', 'assertTopicNotRecentlyCovered(', 'modifyRouterTs(', 'modifyBlogArticlesTsx(', 'modifySeoService(', 'recordSourceUrl(', 'generateArticleImage(']) {
    assert.equal(fn.includes(forbidden), false, `${forbidden} non va chiamata in ripresa`);
  }
  // Ma i gate di contenuto sulla lingua nuova ci sono tutti.
  for (const required of ['assertNoFabricatedLaborOfficeCrossLocale(data)', 'assertNoFiscalErrorsInLocales(', 'assertGeneratedArticleQuality(data', 'repairGeneratedArticleSourceCopy(', 'assertYmylPublishable(data', 'assertFactualityGatesWithScratch(data', 'findLocalizedSlugOwner(']) {
    assert.ok(fn.includes(required), `${required} deve girare sulla lingua ripresa`);
  }
  assert.match(fn, /addLocaleToSlugRow\(slugSrc, data\.id, locale, data\.slugs\[locale\]\)/u);
  // Una lingua ripresa non riscrive mai le lingue gia' pubblicate.
  assert.match(fn, /for \(const locale of added\) \{\s+const bodyFile = /u);
  // Con lingue ancora in attesa il record conserva la bozza AGGIORNATA: il run dopo non
  // ricrea vuota la lingua appena aggiunta (il gate missingAtWrite scarterebbe la nuova).
  assert.match(fn, /return \{ added, remaining, reason: 'added', draftData: data, partialImageAlt: remainingImageAlt \};/u);
  assert.match(block, /missingFields: remainingFields,\s+draft: \{\s+\.\.\.claimedRecord\.draft,\s+data: outcome\.draftData \?\? claimedRecord\.draft\.data,/u);
});

test('create-article: il gate fattuale della ripresa usa i campi scratch e li cancella anche se rigetta', () => {
  const at = CREATE_ARTICLE.indexOf('function assertFactualityGatesWithScratch(');
  const helper = CREATE_ARTICLE.slice(at, CREATE_ARTICLE.indexOf('\n}\n', at));
  assert.ok(at > 0);
  assert.match(helper, /_sourceDate: \{ value: sourceDate, configurable: true, enumerable: false \}/u);
  assert.match(helper, /try \{\s+assertArticlePassesFactualityGates\(article\);\s+\} finally \{\s+delete article\._sourceUrl;\s+delete article\._sourceText;\s+delete article\._sourceDate;/u);
});
