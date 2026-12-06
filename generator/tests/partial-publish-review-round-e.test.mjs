/**
 * Giro della review 09:25Z della pubblicazione parziale (decisione 17). `node --test`.
 *
 * Tre classi, ciascuna chiusa nella funzione comune e pinnata qui:
 *   1. un record di ripresa illeggibile non ferma la sezione (per OGNI lettore);
 *   2. «campo tolto e non ricreato»: una lingua torna visibile solo con tutti i
 *      campi dell'articolo completo, `imageAlt` compreso;
 *   3. i bersagli del lock di registrazione derivano dalle lingue pubblicate, con
 *      una sola fonte per i due percorsi di registrazione.
 * Piu' le tre domande della review: recupero SEO, temporanei nella cartella dei
 * record. Gli esempi sono inventati.
 */
import './lib/stdout-off-runner-pipe.mjs'; // stdout e' la pipe dei frame di node:test (issue 1819)
import '../../host/cantonSectionsBootstrap.mjs';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildPartialResumeRecord,
  fallbackImageAlt,
  listPartialResumeRecords,
  missingPublicationFields,
  partialResumeFilePath,
  planPartialPublish,
  removeStrayPartialResumeTempFiles,
  restoreImageAltForLocales,
  strippedImageAltOf,
  stripLocalesFromArticle,
  writePartialResumeRecord,
} from '../scripts/lib/partial-translation-publish.mjs';
import { missingPendingTranslationFields } from '../scripts/lib/pending-article-translations.mjs';
import { buildMetaBlockLines } from '../scripts/lib/article-meta-block.mjs';
import {
  REGISTER_LOCK_LOCALES,
  RegisterLockError,
  beginRegisterLock,
  normalizeRegisterLockLocales,
  readRegisterLock,
  registerLockPath,
  resolveRegisterLock,
} from '../scripts/lib/register-lock.mjs';
import { publishedLocalesOfRow, valuesForArticle } from '../scripts/recover-seo-orphans.mjs';
import {
  capturePendingTranslationRecovery,
  restorePendingTranslationRecovery,
} from '../../scripts/ci/pending-translation-recovery.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = fs.readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const T0 = new Date('2026-12-06T08:00:00.000Z');

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-review-e-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Articolo completo inventato a quattro lingue, con alt per ciascuna. */
function fullArticle() {
  return {
    id: 'bonus-mobilita-cantone-esempio',
    slugs: { it: 'bonus-mobilita-cantone-esempio', en: 'mobility-bonus-example-canton', de: 'mobilitaetsbonus-beispielkanton', fr: 'bonus-mobilite-canton-exemple' },
    imageAlt: {
      it: 'Una strada di campagna',
      en: 'A country road',
      de: 'Eine Landstrasse im Grünen',
      fr: 'Une route de campagne',
    },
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
        title: 'Mobilitätsbonus im Beispielkanton',
        excerpt: 'Ein erfundener Leitfaden zum Bonus für alle, die täglich pendeln.',
        body1: 'Der Mobilitätsbonus unterstützt Personen, die jeden Tag dieselbe Strecke zur Arbeit zurücklegen.',
        faq: [{ q: 'Wer hat Anspruch auf den Bonus?', a: 'Personen, die im Kanton arbeiten und täglich pendeln.' }],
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

/** Come l'articolo pubblicato al terzo tentativo: DE incompleto, poi tolto. */
function partialArticle() {
  const data = fullArticle();
  delete data.content.de.body1;
  delete data.content.de.faq;
  const missing = missingPendingTranslationFields(data);
  const plan = planPartialPublish(data, missing);
  assert.deepEqual(plan.missingLocales, ['de']);
  stripLocalesFromArticle(data, plan.missingLocales);
  return { data, plan, missing };
}

// ── 1. Un record illeggibile non ferma la sezione ───────────────────────────

function seedRecords(dir) {
  const { data, plan, missing } = partialArticle();
  const make = (articleId) => buildPartialResumeRecord({
    section: 'frontaliere',
    articleId,
    missingLocales: plan.missingLocales,
    missingFields: missing,
    attemptsSpent: 3,
    draft: { schema: 1, section: 'frontaliere', articleId, data: { ...structuredClone(data), id: articleId } },
    now: T0,
  });
  const good = make('articolo-sano-esempio');
  const broken = make('articolo-rovinato-esempio');
  writePartialResumeRecord(dir, 'frontaliere', good);
  writePartialResumeRecord(dir, 'frontaliere', broken);
  return { good, broken };
}

test('un record JSON corrotto non lancia: si scarta quel solo record con un avviso su stderr', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'partial-publish-resume');
  const { good, broken } = seedRecords(dir);
  fs.writeFileSync(partialResumeFilePath(dir, broken.articleId), '{ non e\' json');
  const warn = mock.method(console, 'warn', () => {});
  try {
    // Nessun `onInvalid`: e' il caso di un chiamante che non sa dei record rovinati.
    const records = listPartialResumeRecords(dir, 'frontaliere');
    assert.deepEqual(records.map((record) => record.articleId), [good.articleId]);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), /PARTIAL_RESUME_RECORD_INVALID file=[a-f0-9]{64}\.json/u);
  } finally {
    warn.mock.restore();
  }
}));

test('un record con schema o identita\' invalidi si scarta come uno illeggibile, e onInvalid li conta', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'partial-publish-resume');
  const { good, broken } = seedRecords(dir);
  const file = partialResumeFilePath(dir, broken.articleId);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), attempts: 'molti' }));
  const seen = [];
  const records = listPartialResumeRecords(dir, 'frontaliere', { onInvalid: (name) => seen.push(name) });
  assert.deepEqual(records.map((record) => record.articleId), [good.articleId]);
  assert.deepEqual(seen, [path.basename(file)]);
}));

test('riscrivere il record di un articolo il cui file e\' rovinato lo sostituisce invece di fermare il publish', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'partial-publish-resume');
  const { broken } = seedRecords(dir);
  fs.writeFileSync(partialResumeFilePath(dir, broken.articleId), '');
  const warn = mock.method(console, 'warn', () => {});
  try {
    const result = writePartialResumeRecord(dir, 'frontaliere', broken);
    assert.equal(result.written, true);
    assert.equal(warn.mock.callCount(), 1);
  } finally {
    warn.mock.restore();
  }
  assert.equal(listPartialResumeRecords(dir, 'frontaliere').length, 2);
}));

test('create-article: la lista dei record scarta i rovinati e lo scrive nel report, prima della selezione', () => {
  const call = CREATE_ARTICLE.indexOf('listPartialResumeRecords(PARTIAL_RESUME_DIR, SECTION_NAME, {');
  assert.ok(call > 0, 'il chiamante passa un gestore dei record invalidi');
  const block = CREATE_ARTICLE.slice(call, call + 900);
  assert.match(block, /onInvalid: \(name, error\) =>/u);
  assert.match(block, /console\.warn\(`PARTIAL_RESUME_RECORD_INVALID/u);
  assert.match(CREATE_ARTICLE, /RUN_REPORT\.notes\.push\(`Partial publish resume: \$\{discardedPartialRecords\.length\} unreadable record\(s\) discarded/u);
  // Nessun chiamante di lista nel corpus la usa senza passare dalla funzione comune.
  for (const rel of ['generator/scripts/create-article.mjs', 'scripts/ci/pending-translation-recovery.mjs']) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(source, /readdirSync\([^)]*partial/iu, `${rel} legge i record solo dalla funzione comune`);
  }
});

// ── 2. «Campo tolto e non ricreato»: imageAlt ───────────────────────────────

test('riproduzione: una lingua aggiunta dalla ripresa senza il suo alt esce dal meta senza imageAlt', () => {
  const { data } = partialArticle();
  // Cio' che la ripresa fa oggi: ritraduce title/excerpt/body/FAQ e aggiunge lo slug.
  const full = fullArticle();
  data.content.de = structuredClone(full.content.de);
  data.slugs.de = full.slugs.de;
  const lines = buildMetaBlockLines(data, 'de');
  assert.equal(lines.some((line) => line.includes('.imageAlt')), false, 'senza il fix il meta de non ha imageAlt');
  assert.ok(missingPublicationFields(data, ['de']).includes('de.imageAlt'), 'la validazione lo vede');
});

test('lo strip mette da parte l\'alt della lingua tolta e non lo lascia nell\'articolo pubblicato', () => {
  const { data } = partialArticle();
  assert.equal(data.imageAlt.de, undefined);
  assert.deepEqual(strippedImageAltOf(data), { de: 'Eine Landstrasse im Grünen' });
  assert.equal(Object.keys(data).includes('_partialImageAlt'), false, 'non enumerabile: non entra nei JSON');
  assert.equal(JSON.stringify(data).includes('Landstrasse'), false);
});

test('classe: dopo lo strip e la ripresa la lingua ha gli stessi campi e lo stesso meta dell\'articolo completo', () => {
  const full = fullArticle();
  const { data } = partialArticle();
  const stash = strippedImageAltOf(data);
  const resumed = structuredClone(data);
  resumed.content.de = structuredClone(full.content.de);
  resumed.slugs.de = full.slugs.de;
  assert.deepEqual(restoreImageAltForLocales(resumed, ['de'], stash), []);
  assert.deepEqual(missingPublicationFields(resumed, ['de']), []);
  assert.deepEqual(buildMetaBlockLines(resumed, 'de'), buildMetaBlockLines(full, 'de'));
  // Ogni chiave per-lingua dell'articolo completo e' tornata: nessun campo perso.
  for (const field of Object.keys(full.content.de)) assert.ok(field in resumed.content.de, `content.de.${field}`);
  assert.equal(resumed.slugs.de, full.slugs.de);
  assert.equal(resumed.imageAlt.de, full.imageAlt.de);
});

test('un alt messo da parte inutilizzabile (copia dell\'italiano, vuoto) ripiega sul titolo tradotto', () => {
  const { data } = partialArticle();
  const full = fullArticle();
  for (const stash of [{ de: 'Una strada di campagna' }, { de: '   ' }, {}]) {
    const resumed = structuredClone(data);
    resumed.content.de = structuredClone(full.content.de);
    resumed.slugs.de = full.slugs.de;
    assert.deepEqual(restoreImageAltForLocales(resumed, ['de'], stash), []);
    assert.equal(resumed.imageAlt.de, fallbackImageAlt('de', full.content.de.title));
    assert.match(resumed.imageAlt.de, /^Redaktionelles Bild zu: Mobilitätsbonus/u);
    assert.deepEqual(missingPublicationFields(resumed, ['de']), []);
  }
});

test('senza alt utilizzabile e senza titolo la lingua non e\' pubblicabile; una fonte senza alt non ne pretende uno', () => {
  const { data } = partialArticle();
  const noTitle = structuredClone(data);
  noTitle.content.de = { excerpt: 'Ein erfundener Text.' };
  assert.deepEqual(restoreImageAltForLocales(noTitle, ['de'], {}), ['de']);
  assert.ok(missingPublicationFields(noTitle, ['de']).includes('de.imageAlt'));

  const noSourceAlt = structuredClone(data);
  delete noSourceAlt.imageAlt;
  assert.deepEqual(restoreImageAltForLocales(noSourceAlt, ['de'], {}), []);
  noSourceAlt.content.de = structuredClone(fullArticle().content.de);
  noSourceAlt.slugs.de = 'mobilitaetsbonus-beispielkanton';
  assert.deepEqual(missingPublicationFields(noSourceAlt, ['de']), []);
});

test('la validazione di visibilita\' nomina ogni campo che manca alla lingua', () => {
  const { data } = partialArticle();
  data.content.de = { title: 'Mobilitätsbonus' };
  assert.deepEqual(
    missingPublicationFields(data, ['de']),
    ['de.excerpt', 'de.body1', 'de.faq', 'de.imageAlt', 'de.slug'],
  );
});

test('create-article: la ripresa rimette l\'alt e valida PRIMA di scrivere la lingua, e il record porta gli alt', () => {
  const restore = CREATE_ARTICLE.indexOf('restoreImageAltForLocales(data, added, partialImageAlt)');
  const validate = CREATE_ARTICLE.indexOf('missingPublicationFields(data, added)');
  const write = CREATE_ARTICLE.indexOf('if (!alreadyWritten) modifyLocaleFile(data, locale);');
  const gates = CREATE_ARTICLE.indexOf('preserveMunicipalityNamesInMetadata(data);', restore);
  assert.ok(restore > 0 && validate > restore && write > validate, 'alt, poi validazione, poi scrittura');
  assert.ok(gates > restore && gates < validate, 'l\'alt passa dai gate dei toponimi come gli altri campi');
  assert.match(CREATE_ARTICLE, /partialImageAlt: strippedImageAltOf\(data\),/u);
  assert.match(CREATE_ARTICLE, /partialImageAlt: outcome\.partialImageAlt \?\? claimedRecord\.draft\.partialImageAlt \?\? \{\},/u);
  // Una sola definizione del ripiego dell'alt: il percorso primario usa la stessa funzione.
  assert.match(CREATE_ARTICLE, /fallbackImageAlt\(locale, itTitle\)/u);
  assert.doesNotMatch(CREATE_ARTICLE, /Redaktionelles Bild zu:/u);
});

// ── 3. Bersagli del lock: dalle lingue pubblicate, una sola fonte ───────────

function registerLockTargetsFromSource(config) {
  const start = CREATE_ARTICLE.indexOf('function registerLockTargets(');
  const end = CREATE_ARTICLE.indexOf('// Called once at the top of `main()`', start);
  assert.ok(start > 0 && end > start, 'registerLockTargets e\' nel sorgente');
  const body = CREATE_ARTICLE.slice(start, end);
  const factory = new Function(
    'ARTICLE_SECTION_CONFIGS', 'SECTION_NAME', 'RegisterLockError', 'registerLockFile', 'corpusPath', 'resolve',
    'normalizeRegisterLockLocales',
    `${body}\nreturn registerLockTargets;`,
  );
  return factory(
    { frontaliere: config }, 'frontaliere', RegisterLockError, (section) => `lock-${section}.json`,
    (value) => value, (value) => value, normalizeRegisterLockLocales,
  );
}

const SECTION_CONFIG = {
  updateRouterUnion: false,
  slugDataFile: 'slugs.ts',
  registryFile: 'registry.ts',
  seoFile: 'seo.ts',
  metaPrefix: 'meta',
  bodyDir: 'bodies',
};

test('normalizeRegisterLockLocales: it c\'e\' sempre, l\'assenza o un valore malformato significa tutte e quattro', () => {
  assert.deepEqual(normalizeRegisterLockLocales(undefined), [...REGISTER_LOCK_LOCALES]);
  assert.deepEqual(normalizeRegisterLockLocales('en'), [...REGISTER_LOCK_LOCALES]);
  assert.deepEqual(normalizeRegisterLockLocales(['fr', 'en']), ['it', 'en', 'fr']);
  assert.deepEqual(normalizeRegisterLockLocales(['en', 'xx', 'it', 'de', 'fr']), ['it', 'en', 'de', 'fr']);
  assert.deepEqual(normalizeRegisterLockLocales([]), ['it']);
});

test('target del lock: 3 lingue su 4 -> 3 lingue (meta e body); articolo completo -> 4, identico a prima', () => {
  const targets = registerLockTargetsFromSource(SECTION_CONFIG);
  const locales = (list) => list.map((t) => /meta-(\w+)\.ts$/u.exec(t.absPath)).filter(Boolean).map((m) => m[1]);
  const three = targets('esempio-id', 'frontaliere', ['it', 'en', 'fr']);
  const four = targets('esempio-id', 'frontaliere', ['it', 'en', 'de', 'fr']);
  const legacy = targets('esempio-id', 'frontaliere');
  assert.equal(three.length, 3 + 3 * 2);
  assert.equal(four.length, 3 + 4 * 2);
  assert.deepEqual(legacy.map((t) => t.absPath), four.map((t) => t.absPath), 'un lock senza lingue vale per tutte e quattro');
  assert.deepEqual(locales(three).sort(), ['en', 'fr', 'it']);
  assert.equal(three.some((t) => /meta-de|\/de\//u.test(t.absPath)), false);
});

test('un run interrotto dopo le scritture di un articolo a 3 lingue non blocca la sezione; senza le lingue nel lock si', () => withTmp((root) => {
  const targets = registerLockTargetsFromSource(SECTION_CONFIG);
  const id = 'esempio-parziale-2026';
  const writeCorpus = () => {
    fs.writeFileSync(path.join(root, 'slugs.ts'), `  '${id}': { it: '${id}', en: 'example-partial', fr: 'exemple-partiel' },\n`);
    fs.writeFileSync(path.join(root, 'registry.ts'), `  id: '${id}',\n`);
    fs.writeFileSync(path.join(root, 'seo.ts'), `  'blog-${id}': {},\n`);
    fs.mkdirSync(path.join(root, 'services/locales'), { recursive: true });
    for (const locale of ['it', 'en', 'fr']) {
      fs.writeFileSync(path.join(root, `services/locales/meta-${locale}.ts`), `    'blog.article.${id}.title': 'x',\n`);
      fs.mkdirSync(path.join(root, 'services/locales/bodies', locale), { recursive: true });
      fs.writeFileSync(path.join(root, 'services/locales/bodies', locale, `${id}.ts`), 'export default {};\n');
    }
  };
  const absolute = (build) => (lockId, section, locales) => build(lockId, section, locales)
    .map((t) => ({ ...t, absPath: path.join(root, t.absPath) }));
  writeCorpus();

  // Il marker che il percorso di registrazione scrive: porta le lingue pubblicate.
  fs.mkdirSync(path.join(root, 'generator/data'), { recursive: true });
  beginRegisterLock(root, id, 'frontaliere', { locales: ['it', 'en', 'fr'] });
  assert.deepEqual(readRegisterLock(root, 'frontaliere').locales, ['it', 'en', 'fr']);
  const outcome = resolveRegisterLock(root, absolute(targets), 'frontaliere');
  assert.equal(outcome.state, 'committed', 'le tre lingue presenti sono una transazione completa');
  assert.equal(fs.existsSync(registerLockPath(root, 'frontaliere')), false);

  // Prima del fix il marker non portava le lingue: stessi file, bersagli a quattro lingue.
  beginRegisterLock(root, id, 'frontaliere');
  assert.deepEqual(readRegisterLock(root, 'frontaliere').locales, ['it', 'en', 'de', 'fr']);
  assert.throws(() => resolveRegisterLock(root, absolute(targets), 'frontaliere'), (error) => error instanceof RegisterLockError && /SPLIT/u.test(error.message));
}));

test('create-article: entrambi i percorsi di registrazione scrivono nel lock le lingue pubblicate, con una sola derivazione', () => {
  const calls = CREATE_ARTICLE.match(/beginRegisterLock\(data\.id, articleLocales\(data\)\);/gu) ?? [];
  assert.equal(calls.length, 2, 'percorso primario e registerArticleFiles()');
  assert.doesNotMatch(CREATE_ARTICLE, /beginRegisterLock\(data\.id\);/u);
  assert.match(CREATE_ARTICLE, /beginRegisterLockImpl\(PROJECT_ROOT, id, SECTION_NAME, \{ locales \}\)/u);
  assert.match(CREATE_ARTICLE, /for \(const locale of normalizeRegisterLockLocales\(locales\)\)/u);
  const lock = fs.readFileSync(path.join(ROOT, 'generator/scripts/lib/register-lock.mjs'), 'utf8');
  assert.match(lock, /buildTargets\(lock\.id, lock\.section, lock\.locales\)/u);
});

// ── Domanda: recupero SEO su una riga parziale ──────────────────────────────

function metaMaps(locales, id) {
  const meta = new Map();
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const has = locales.includes(locale);
    const field = (value) => new Map(has ? [[id, value]] : []);
    meta.set(locale, new Map([
      ['title', field(`Titolo ${locale}`)],
      ['excerpt', field(`Estratto ${locale}`)],
      ['imageAlt', field(`Alt ${locale}`)],
      ['seoDescription', field(undefined)],
      ['ogDescription', field(undefined)],
    ]));
  }
  return meta;
}

test('recupero SEO: una riga parziale legge i meta delle sole lingue pubblicate', () => {
  const id = 'esempio-parziale-2026';
  const row = { it: id, en: 'example-partial', fr: 'exemple-partiel' };
  assert.deepEqual(publishedLocalesOfRow(row), ['it', 'en', 'fr']);
  const values = valuesForArticle(metaMaps(['it', 'en', 'fr'], id), id, row);
  assert.deepEqual(Object.keys(values.content), ['it', 'en', 'fr']);
  assert.deepEqual(Object.keys(values.imageAlt), ['it', 'en', 'fr']);
});

test('recupero SEO: una lingua con slug ma senza meta resta un errore, e senza riga valgono le quattro come prima', () => {
  const id = 'esempio-completo-2026';
  const full = { it: id, en: 'example-full', de: 'beispiel-voll', fr: 'exemple-complet' };
  assert.throws(() => valuesForArticle(metaMaps(['it', 'en', 'fr'], id), id, full), /meta de missing title, excerpt, imageAlt/u);
  assert.throws(() => valuesForArticle(metaMaps(['it', 'en', 'fr'], id), id, undefined), /meta de missing/u);
  assert.deepEqual(Object.keys(valuesForArticle(metaMaps(['it', 'en', 'de', 'fr'], id), id, full).content), ['it', 'en', 'de', 'fr']);
});

// ── Domanda: file temporanei nella cartella dei record ──────────────────────

test('i .tmp di un\'interruzione si tolgono, e solo quelli: record e altri file restano', () => withTmp((tmp) => {
  const dir = path.join(tmp, 'partial-publish-resume');
  const { good } = seedRecords(dir);
  const sha = path.basename(partialResumeFilePath(dir, good.articleId), '.json');
  const strays = [`${sha}.json.4242.0.tmp`, `${'a'.repeat(64)}.json.7.12.tmp`];
  for (const name of strays) fs.writeFileSync(path.join(dir, name), '{"parziale"');
  fs.writeFileSync(path.join(dir, 'NOTE.txt'), 'non toccare');
  const removed = removeStrayPartialResumeTempFiles(dir);
  assert.deepEqual(removed.sort(), strays.sort());
  assert.ok(fs.existsSync(partialResumeFilePath(dir, good.articleId)));
  assert.ok(fs.existsSync(path.join(dir, 'NOTE.txt')));
  assert.deepEqual(removeStrayPartialResumeTempFiles(path.join(tmp, 'assente')), []);
}));

test('il recovery non porta un .tmp nel commit di ripristino dei record', () => withTmp((tmp) => {
  const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Test');
  const relative = 'data/sections/frontaliere/partial-publish-resume';
  const dir = path.join(tmp, relative);
  const { good } = seedRecords(dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');
  const checkpoint = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'partial-checkpoint-')), 'checkpoint.json');
  try {
    // Un run di ripresa consuma un tentativo e muore a meta' di una scrittura.
    const file = partialResumeFilePath(dir, good.articleId);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...record, attempts: 1 }));
    capturePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    git('reset', '--hard', 'HEAD', '-q');
    // Il residuo compare dopo il reset (un processo ancora in uscita, un git clean saltato).
    const stray = path.join(dir, `${path.basename(file, '.json')}.json.99.3.tmp`);
    fs.writeFileSync(stray, '{"parziale"');
    restorePendingTranslationRecovery({ root: tmp, section: 'frontaliere', checkpointPath: checkpoint });
    assert.equal(fs.existsSync(stray), false);
    assert.equal(git('diff', '--cached', '--name-only').includes('.tmp'), false);
    assert.equal(git('ls-files', '--others', '--exclude-standard').includes('.tmp'), false);
  } finally {
    fs.rmSync(path.dirname(checkpoint), { recursive: true, force: true });
  }
}));

test('create-article: i .tmp si tolgono prima di ogni staging dei record (ripresa e primo publish)', () => {
  const clean = CREATE_ARTICLE.match(/removeStrayPartialResumeTempFiles\(PARTIAL_RESUME_DIR\);/gu) ?? [];
  assert.equal(clean.length, 2);
  assert.ok(CREATE_ARTICLE.indexOf('removeStrayPartialResumeTempFiles(PARTIAL_RESUME_DIR);')
    < CREATE_ARTICLE.indexOf('const discardedPartialRecords = [];'));
  const primary = CREATE_ARTICLE.indexOf('if (data._partialPlan && PARTIAL_RESUME_DIR) {\n    removeStrayPartialResumeTempFiles');
  assert.ok(primary > 0, 'pulizia prima della scrittura del record del primo publish');
  assert.ok(primary < CREATE_ARTICLE.indexOf('const written = writePartialResumeRecord(PARTIAL_RESUME_DIR'));
});
