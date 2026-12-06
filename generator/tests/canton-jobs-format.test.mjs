/**
 * canton-jobs-format.mjs — formato «Nuovi annunci di lavoro nel cantone» dietro
 * CANTON_JOBS_FORMAT_SECTIONS (pilota formati ricorrenti sui dati, 05/12/2026).
 * Run with `node --test generator/tests/canton-jobs-format.test.mjs`.
 *
 * Nessuna rete: il dato arriva da fixture e `fetchShard`/`getUrl` sono iniettati.
 */
import '../../host/cantonSectionsBootstrap.mjs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CANTON_JOBS_FORMAT_ENV,
  JOBS_FORMAT_LIST_MAX,
  JOBS_FORMAT_LIST_MIN,
  JOBS_FORMAT_MARKER,
  JOBS_FORMAT_MIN_NEW,
  buildComuneCanonicalizer,
  buildJobsDigest,
  buildJobsFormatSourceContent,
  chooseHeadline,
  hasCurrencyAmount,
  moneyAmount,
  spellNumerals,
  numericExpressions,
  JOBS_FORMAT_GET_RETRIES,
  JOBS_FORMAT_GET_TIMEOUT_MS,
  JOBS_FORMAT_TOTAL_BUDGET_MS,
  JOBS_FORMAT_MAX_DATA_AGE_MS,
  assertTrustedShard,
  datesNotInFacts,
  compareText,
  fetchCantonJobsShard,
  headlineVariants,
  isAgencyEmployer,
  isJobsFormatSection,
  jobsFormatFacts,
  numbersNotInFacts,
  jobsFormatSourceUrl,
  lastJobsFormatRunMs,
  parseJobsFormatSections,
  pickJobsFormat,
  recentOtherCantonArticles,
  resolveComune,
  shouldRunJobsFormat,
  verifyJobsFormatArticle,
  JOBS_FORMAT_POST_REPAIR_REASON,
} from '../scripts/lib/canton-jobs-format.mjs';
import { findTemplateClone, jaccard, topicSkeleton } from '../scripts/lib/canton-nonnews.mjs';
import { buildCantonProfile } from '../scripts/lib/canton-section-profile.mjs';
import { destinationPaths, loadBodyLinkDestinations } from '../scripts/lib/body-link-destinations.mjs';
import { EXPECTED_ABSENT_RC_KEYS, RC_TO_ENV } from '../scripts/load-rc-env.mjs';
import { makeLedgerEntry, newsUrlKey } from '../scripts/lib/source-url-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const NOW = Date.parse('2026-12-05T12:00:00Z');
const HOUR = 3_600_000;
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const DEST = loadBodyLinkDestinations();

let seq = 0;
/** Un annuncio dello shard (forma di `jobs-<cantone>-it.json`) comparso `hoursAgo` ore fa. */
function job({ title = 'Collaboratore amministrativo', company = `Datore ${seq}`, comune = 'Bern', hoursAgo = 5, canton = 'BE', extra = {} } = {}) {
  seq += 1;
  const id = `job-${seq}`;
  return {
    id, slug: `${id}-${company}-${comune}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, ''),
    title, company, companyKey: company.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    location: comune, addressLocality: comune, canton,
    salaryMin: 58000, salaryMax: 88000, currency: 'CHF', salarySource: 'estimated',
    datePosted: new Date(NOW - hoursAgo * HOUR).toISOString(),
    firstSeenAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
    ...extra,
  };
}

/** `n` annunci nuovi di datori e titoli distinti, su comuni a rotazione. */
function freshJobs(n, { comuni = ['Bern', 'Thun', 'Biel/Bienne', 'Langenthal'], canton = 'BE', title = (i) => `Posizione numero ${i} reparto ${i * 7}` } = {}) {
  return Array.from({ length: n }, (_, i) => job({ title: title(i), company: `Azienda ${canton} ${i}`, comune: comuni[i % comuni.length], hoursAgo: 2 + i * 0.5, canton }));
}

// ── La manopola ──────────────────────────────────────────────────────────────

test('manopola: assente o vuota = nessuna sezione, come oggi', () => {
  for (const raw of [undefined, null, '', '  ', ',;']) {
    assert.deepEqual([...parseJobsFormatSections(raw).sections], [], JSON.stringify(raw));
    assert.equal(isJobsFormatSection('canton-be', { [CANTON_JOBS_FORMAT_ENV]: raw }), false);
  }
  assert.equal(isJobsFormatSection('canton-be', {}), false);
});

test('manopola: stessa sintassi di CANTON_NONNEWS_SECTIONS (id, codice, all)', () => {
  const env = { [CANTON_JOBS_FORMAT_ENV]: 'canton-be, GR, vs' };
  assert.equal(isJobsFormatSection('canton-be', env), true);
  assert.equal(isJobsFormatSection('canton-gr', env), true);
  assert.equal(isJobsFormatSection('canton-vs', env), true);
  assert.equal(isJobsFormatSection('canton-zh', env), false, 'ZH e\' il controllo del pilota: resta fuori');
  assert.equal(isJobsFormatSection('canton-zh', { [CANTON_JOBS_FORMAT_ENV]: 'all' }), true);
});

test('Remote Config: la chiave e\' in RC_TO_ENV, attesa assente, mai nella lista dei vuoti ammessi', () => {
  assert.deepEqual(RC_TO_ENV.CANTON_JOBS_FORMAT_SECTIONS, ['CANTON_JOBS_FORMAT_SECTIONS']);
  assert.equal(EXPECTED_ABSENT_RC_KEYS.has('CANTON_JOBS_FORMAT_SECTIONS'), true);
});

// ── Aggancio: attivo solo con RC e pool notizie vuoto ────────────────────────

test('aggancio: gira solo con la sezione in RC e senza un articolo dal pool notizie', () => {
  const on = { [CANTON_JOBS_FORMAT_ENV]: 'canton-be' };
  assert.deepEqual(shouldRunJobsFormat({ section: 'canton-be', env: on }), { run: true, reason: 'ok' });
  // RC vuoto o con un altro cantone: spento, comportamento di prima.
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: {} }).reason, 'disabled');
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: { [CANTON_JOBS_FORMAT_ENV]: 'canton-gr' } }).reason, 'disabled');
  // Pool notizie non vuoto: le notizie hanno sempre la precedenza.
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: on, newsSuccess: true }).reason, 'news-pool-not-empty');
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: on, candidateSuccess: true }).run, false);
  // Mai in dry-run ne' a budget wall-clock finito.
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: on, dryRun: true }).reason, 'dry-run');
  assert.equal(shouldRunJobsFormat({ section: 'canton-be', env: on, wallExceeded: true }).reason, 'wall-budget');
  // Le sezioni storiche non sono cantonali.
  assert.equal(shouldRunJobsFormat({ section: 'frontaliere', env: { [CANTON_JOBS_FORMAT_ENV]: 'all' } }).reason, 'not-canton');
});

test('create-article: il formato e\' un `if` prima della Fase 2, gated da shouldRunJobsFormat, e verifica l\'articolo prima del gate qualita\'', () => {
  const iPhase2 = CREATE_ARTICLE.indexOf('// ── Phase 2: Evergreen fallback');
  const iJobs = CREATE_ARTICLE.indexOf('const jobsGate = shouldRunJobsFormat({');
  const iDryRun = CREATE_ARTICLE.indexOf('if (!newsSuccess && !candidateSuccess && DRY_RUN_SCAN) {');
  assert.ok(iJobs > 0 && iPhase2 > iJobs && iDryRun > iPhase2, 'ordine: formato annunci, poi la catena della Fase 2');
  const block = CREATE_ARTICLE.slice(iJobs, iPhase2);
  assert.match(block, /newsSuccess,\s*candidateSuccess,/);
  assert.match(block, /dryRun: DRY_RUN_SCAN/);
  assert.match(block, /wallExceeded: wallBudgetExceeded\(\)/);
  assert.match(block, /if \(jobsGate\.run && IS_CANTON\)/);
  assert.match(block, /CANTON_JOBS_FORMAT_SKIPPED section=/);
  assert.match(block, /_cantonSourceContent: jobsPick\.sourceContent/);
  // Un rifiuto non e' un exit: il run prosegue nella catena di prima.
  assert.doesNotMatch(block, /exitAfterFlush/);
  // La verifica contro il dataset precede assertGeneratedArticleQuality.
  const iVerify = CREATE_ARTICLE.indexOf('verifyJobsFormatArticle(data, pageContent)');
  const iQuality = CREATE_ARTICLE.indexOf('assertGeneratedArticleQuality(data);\n\n  // Step 3d');
  assert.ok(iVerify > 0 && iQuality > iVerify);
  assert.match(CREATE_ARTICLE, /throw qualityRejectError\(`\[jobs-format\] \$\{describeJobsFormatViolations\(jobsFormatVerdict\)\}`\)/);
});

test('guard finale: gira sull\'articolo FINALE, dopo riparazioni e link e prima di immagine e scritture, con motivo dedicato', () => {
  const iFinal = CREATE_ARTICLE.indexOf('verifyJobsFormatArticle(data, pageContent, { final: true, section:');
  // L'ultima riparazione PRIMA del guard finale: il percorso di ripresa delle traduzioni parziali ne ha una propria piu' in basso.
  const iRepair = CREATE_ARTICLE.lastIndexOf('await repairGeneratedArticleSourceCopy(', iFinal);
  const iImage = CREATE_ARTICLE.indexOf('const imagePath = await generateArticleImage(data');
  // La firma e' `beginRegisterLock(data.id, ...)` (con le lingue dalla pubblicazione parziale): si ancora al nome e al primo argomento.
  const iLock = CREATE_ARTICLE.indexOf('beginRegisterLock(data.id', iFinal);
  assert.ok(iRepair > 0 && iFinal > iRepair && iImage > iFinal && iLock > iImage, 'ordine: riparazione, guard finale, immagine, scrittura');
  assert.ok(CREATE_ARTICLE.indexOf('verifyJobsFormatArticle(data, pageContent)') < iRepair, 'il guard iniziale resta prima della riparazione');
  assert.match(CREATE_ARTICLE, /throw error;\n  \}\n\n  \/\/ Step 3b/);
  assert.match(CREATE_ARTICLE, /\[jobs-format-post-repair\]/);
  assert.equal(JOBS_FORMAT_POST_REPAIR_REASON, 'jobs-format-post-repair');
  assert.match(CREATE_ARTICLE, /e\.jobsFormatRejectReason \|\| 'quality'/);
});

test('guard finale: una riparazione che reintroduce un importo o una cifra non supportata e\' rifiutata', async () => {
  const r = await pick(freshJobs(14));
  const repaired = articleFrom(r.sourceContent, { extraBody: `Sono ${r.digest.newCount} annunci nuovi.` });
  assert.equal(verifyJobsFormatArticle(repaired, r.sourceContent, { final: true }).ok, true);
  // La riparazione LLM riscrive un paragrafo e vi mette un importo e un numero estranei al dato.
  repaired.content.it.body2 = 'Il ruolo paga CHF 95000 e ci sono 4321 candidati.';
  const verdict = verifyJobsFormatArticle(repaired, r.sourceContent, { final: true });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.violations.some((v) => v.code === 'currency-amount'));
  assert.ok(verdict.violations.some((v) => v.code === 'number-not-in-source'));
});

test('guard finale: importo non supportato in seo.description, seo.ogTitle o imageAlt (4 lingue) e\' rifiutato', async () => {
  const r = await pick(freshJobs(14));
  const clean = () => {
    const a = articleFrom(r.sourceContent, { extraBody: `Sono ${r.digest.newCount} annunci.` });
    a.seo = { title: 'Nuovi annunci', description: 'Un riepilogo.', keywords: 'lavoro', ogTitle: 'Nuovi annunci', ogDescription: 'Offerte.', headline: 'Nuovi', breadcrumbName: 'Annunci' };
    a.imageAlt = { it: 'Ufficio', en: 'Office', de: 'Buero', fr: 'Bureau' };
    return a;
  };
  assert.equal(verifyJobsFormatArticle(clean(), r.sourceContent, { final: true }).ok, true);
  const bad = (mutate) => verifyJobsFormatArticle(mutate(clean()), r.sourceContent, { final: true });
  const seoDesc = bad((a) => { a.seo.description = 'Stipendi da CHF 95000.'; return a; });
  assert.ok(seoDesc.violations.some((v) => v.code === 'currency-amount' && v.detail.startsWith('it.seo.description')), JSON.stringify(seoDesc));
  const alt = bad((a) => { a.imageAlt.de = 'Buero, Lohn 120000 CHF'; return a; });
  assert.ok(alt.violations.some((v) => v.code === 'currency-amount' && v.detail.startsWith('de.imageAlt')), JSON.stringify(alt));
  assert.ok(bad((a) => { a.seo.ogDescription = 'Ben 4321 posti.'; return a; }).violations.some((v) => v.code === 'number-not-in-source'));
  assert.ok(bad((a) => { a.seo = { en: { description: 'Pay EUR 5000' } }; return a; }).violations.some((v) => v.detail.startsWith('en.seo.description')));
  assert.ok(bad((a) => { a.content.fr = { title: 'Emplois', seoDescription: 'Salaire 77777' }; return a; }).violations.some((v) => v.detail.startsWith('fr.seoDescription')));
});

test('ordinamenti deterministici: stesso output con i record in qualsiasi ordine', () => {
  const names = ['Biel/Bienne', 'Bienne/Biel', 'Biel/Bienne', 'Bienne/Biel', 'Thun'];
  const canon = (list) => buildComuneCanonicalizer(list)('Biel');
  assert.equal(canon(names), 'Biel/Bienne', 'a parita\' di frequenza vince il confronto piu\' basso');
  assert.equal(canon([...names].reverse()), canon(names));
  assert.equal(canon([...names].sort(() => 0.5 - Math.random())), canon(names));
  const jobs = [
    ...freshJobs(13),
    ...['Alfa', 'alfa', 'Beta', 'Zeta', 'Àlfa'].map((c, i) => job({ title: `Tecnico ${c}`, company: `Ditta ${c}`, comune: 'Thun', hoursAgo: 3 })),
  ];
  const strip = (d) => JSON.stringify({ l: d.listed.map((j) => j.id), c: d.topComuni, p: d.leaderProfession, e: d.newEmployers, g: d.growingProfessions, top: d.topEmployer });
  const base = strip(digestOf(jobs));
  for (const order of [[...jobs].reverse(), [...jobs].sort((a, b) => (a.id < b.id ? 1 : -1)), [...jobs.slice(5), ...jobs.slice(0, 5)]]) {
    assert.equal(strip(digestOf(order)), base);
  }
  assert.ok(compareText('a', 'B') < 0 && compareText('B', 'a') > 0 && compareText('a', 'a') === 0 && compareText('a', 'A') !== 0);
});

test('template-clone: il salto lascia un motivo leggibile nel run report e il run prosegue nella catena', async () => {
  const block = CREATE_ARTICLE.slice(CREATE_ARTICLE.indexOf('const jobsGate = shouldRunJobsFormat({'), CREATE_ARTICLE.indexOf('// ── Phase 2: Evergreen fallback'));
  assert.match(block, /CANTON_JOBS_FORMAT_SKIPPED section=\$\{SECTION_NAME\} reason=\$\{jobsPick\.reason\}\$\{detail\}/);
  // Il run report porta motivo, causa e dettaglio (compatto, 300 caratteri al massimo), non solo il motivo.
  assert.match(block, /RUN_REPORT\.notes\.push\(`Canton jobs format skipped for \$\{SECTION_NAME\}: \$\{jobsPick\.reason\}\$\{jobsPick\.cause \? ` \(\$\{jobsPick\.cause\}\)` : ''\}\$\{jobsPick\.detail === undefined \? '' : ` \$\{JSON\.stringify\(jobsPick\.detail\)\.slice\(0, 300\)\}`\}`\)/);
  assert.doesNotMatch(block, /exitAfterFlush/);
});

test('importi: qualunque forma e\' rifiutata (simboli, codici ISO, parole in 4 lingue), le cifre senza valuta no', () => {
  const bad = ['$48', '48 $', 'USD 48', '48 USD', 'GBP 1\'200', '£ 30', '¥5000', '₣ 12', '€ 15', '15€', 'Fr. 40', 'fr. 40', 'SFr 40', 'CHF 40', '40 CHF',
    'EUR 40', '40 Franken', 'CHF40', '12 franchi', '12 francs', '12 Euro', '12 euro', '12 dollars', '12 Dollar', '12 dollari', '12 pounds', '12 Pfund', '5 mila franchi', '3 millions de francs'.replace('de ', ''), 'Euro 12', 'Franken 12', 'JPY 500', 'SEK 3', '100 CAD', 'CAD 100', 'TRY 500', 'ALL 20', 'TOP 10', 'PHP 8', 'COP 26'];
  for (const t of bad) assert.equal(hasCurrencyAmount(`Paga ${t} al mese`), true, t);
  const ok = ['Sono 12 annunci a Bern', 'Fino a 3 posti', 'CAD 3D progettista', 'disegnatore CAD', 'Esperto TRY e ALL', 'Dal 2026 al 2027', 'ABC 12', 'Il franco svizzero e\' una valuta', 'Euro e dollari sono valute'];
  for (const t of ok) assert.equal(hasCurrencyAmount(t), false, t);
  const jobsText = { content: { it: { body1: 'Paga $48 l\'ora.' } } };
  assert.ok(verifyJobsFormatArticle(jobsText, `${JOBS_FORMAT_MARKER}\n48`).violations.some((v) => v.code === 'currency-amount'));
});

test('marker d\'elenco: solo 1-2 cifre in una sequenza; un anno a inizio riga si controlla', () => {
  const src = `${JOBS_FORMAT_MARKER}\nFormato: x`;
  const numbers = (text) => verifyJobsFormatArticle({ content: { it: { body1: text } } }, src).violations.filter((v) => v.code === 'number-not-in-source').map((v) => v.detail);
  assert.deepEqual(numbers('2030. Il cantone cresce.'), ['it.body1: 2030']);
  assert.deepEqual(numbers('1. Primo\n2. Secondo\n3. Terzo'), []);
  assert.deepEqual(numbers('1) Primo\n\n2) Secondo'), []);
  // Un marker isolato (nessuna riga vicina con marker) e' un numero come un altro.
  assert.deepEqual(numbers('Testo\n57. Isolato\nAltro'), ['it.body1: 57']);
  // Un anno dentro un elenco vero non e' un marker, e interrompe la sequenza: i due «1.» e «2.» isolati sono numeri.
  assert.deepEqual(numbers('1. Primo\n2030. Anno\n2. Secondo'), ['it.body1: 1, 2030, 2']);
});

test('ledger: l\'articolo del giorno gia\' pubblicato esce PRIMA di scaricare manifest e shard', async () => {
  const jobs = freshJobs(14);
  const first = await pick(jobs);
  const ledger = { [newsUrlKey(first.sourceUrl)]: makeLedgerEntry('x', NOW) };
  let downloads = 0;
  const r = await pickJobsFormat({ section: 'canton-be', now: NOW, ledger, fetchShard: async () => { downloads += 1; return { jobs }; } });
  assert.deepEqual([r.ok, r.reason, downloads], [false, 'already-published-today', 0]);
});

test('download: tetto dell\'attesa CDN di 2 minuti nel caso peggiore (2 GET x 2 tentativi x 30 s)', async () => {
  const seen = [];
  await fetchCantonJobsShard('BE', { getUrl: async (url, opts) => { seen.push(opts); return url.endsWith('manifest.json') ? JSON.stringify({ generatedAt: 'x', counts: { BE: 1 }, cantons: { BE: 1 } }) : '[]'; } }).catch(() => {});
  assert.ok(seen.length >= 1);
  for (const { signal, ...o } of seen) {
    assert.deepEqual(o, { timeoutMs: JOBS_FORMAT_GET_TIMEOUT_MS, retries: JOBS_FORMAT_GET_RETRIES });
    assert.ok(signal instanceof AbortSignal, 'ogni GET porta il signal che annulla la richiesta alla scadenza');
  }
  assert.ok(2 * 2 * JOBS_FORMAT_GET_TIMEOUT_MS * JOBS_FORMAT_GET_RETRIES / 2 <= 120_000);
});

test('link in tutte le lingue: slug cambiato in una traduzione e\' rifiutato, il percorso della lingua e\' ammesso', async () => {
  const r = await pick(freshJobs(14));
  const a = articleFrom(r.sourceContent, { extraBody: 'Fine.' });
  const jobPath = r.sourceContent.match(/\| Link: (\/\S+)$/m)[1];
  a.content.en = { title: 'New jobs', body1: `See [job](${jobPath}).\n\n${jobListOf(r.sourceContent)}` };
  assert.equal(verifyJobsFormatArticle(a, r.sourceContent).ok, true, 'stesso percorso in en');
  a.content.de = { title: 'Neue Stellen', body1: `Siehe [Stelle](${jobPath.replace(/\/$/, '')}-geaendert/).\n\n${jobListOf(r.sourceContent)}` };
  const v = verifyJobsFormatArticle(a, r.sourceContent);
  assert.ok(v.violations.some((x) => x.code === 'foreign-link' && x.detail.startsWith('de.body1')), JSON.stringify(v));
  // La pagina del cantone nella lingua della traduzione (da body-link-destinations) e' ammessa.
  const en = destinationPaths('en', DEST)['jobs-landing:BE'];
  const itPage = destinationPaths('it', DEST)['jobs-landing:BE'];
  assert.ok(r.sourceContent.includes(`- Pagina: ${itPage}`));
  const b = articleFrom(r.sourceContent);
  b.content.en = { title: 'x', body1: `See [BE jobs](${en}).\n\n${jobListOf(r.sourceContent)}` };
  assert.equal(verifyJobsFormatArticle(b, r.sourceContent).ok, true);
  b.content.en.body1 = `See [other](/en/not-allowed/).\n\n${jobListOf(r.sourceContent)}`;
  assert.equal(verifyJobsFormatArticle(b, r.sourceContent).ok, false);
});

test('ledger: una voce con ts nel futuro esce dal confronto recente', () => {
  const ledgers = { 'canton-gr': { a: makeLedgerEntry('futuro', NOW + 60_000), b: makeLedgerEntry('adesso', NOW), c: makeLedgerEntry('ieri', NOW - 24 * HOUR) } };
  assert.deepEqual(recentOtherCantonArticles(ledgers, 'canton-be', { now: NOW }).map((x) => x.id).sort(), ['adesso', 'ieri']);
});

test('guard finale: accetta SOLO i link che il linker emette per questo articolo (la destinazione con un\'ancora nel testo)', async () => {
  const r = await pick(freshJobs(14));
  const options = { final: true, section: 'canton-be' };
  // Il linker porta «offerte di lavoro in Svizzera» alla landing nazionale: quel bersaglio e' suo.
  const linked = articleFrom(r.sourceContent, { extraBody: 'Vedi le [offerte di lavoro in Svizzera](/cerca-lavoro-svizzera/).' });
  assert.equal(verifyJobsFormatArticle(linked, r.sourceContent, options).ok, true);
  // Una destinazione VALIDA di body-link-destinations.json ma senza ancora nel testo non e' un link del linker
  // (l'avrebbe aggiunta una riparazione): rifiutata, come prima lo era solo quella inesistente.
  const destination = destinationPaths('it', DEST)['jobs-landing:AG'];
  assert.equal(destination, '/cerca-lavoro-argovia/');
  const anchorless = articleFrom(r.sourceContent, { extraBody: `Vedi [la guida](${destination}).` });
  assert.ok(verifyJobsFormatArticle(anchorless, r.sourceContent, options).violations.some((v) => v.code === 'foreign-link'));
  // Prima del linker (controllo non finale) nessuna destinazione extra e' ammessa, nemmeno con l'ancora.
  assert.ok(verifyJobsFormatArticle(linked, r.sourceContent).violations.some((v) => v.code === 'foreign-link'));
  const foreign = articleFrom(r.sourceContent, { extraBody: 'Vedi [qui](/pagina-inventata/).' });
  assert.ok(verifyJobsFormatArticle(foreign, r.sourceContent, options).violations.some((v) => v.code === 'foreign-link'));
  // Per lingua: il bersaglio inglese vale se l'ancora e' nel testo inglese, non per il solo testo italiano.
  const english = { content: { it: { body1: `Fine.\n\n${jobListOf(r.sourceContent)}` }, en: { body1: `See [job offers in Switzerland](/en/find-jobs-switzerland/).\n\n${jobListOf(r.sourceContent)}` } } };
  assert.equal(verifyJobsFormatArticle(english, r.sourceContent, options).ok, true);
  const englishNoAnchor = { content: { it: { body1: `Fine.\n\n${jobListOf(r.sourceContent)}` }, en: { body1: `See [the guide](/en/find-jobs-switzerland/).\n\n${jobListOf(r.sourceContent)}` } } };
  assert.ok(verifyJobsFormatArticle(englishNoAnchor, r.sourceContent, options).violations.some((v) => v.code === 'foreign-link' && v.detail.startsWith('en.')));
});

test('futuro: un firstSeenAt dopo `now` (anche di un minuto) e\' escluso da annunci nuovi, elenco, datori e trend', () => {
  const future = (minutes, extra = {}) => job({ title: 'Cuoco di sala', company: 'Ristorante Futuro', comune: 'Bern', hoursAgo: -minutes / 60, ...extra });
  const base = freshJobs(13);
  const plain = digestOf(base);
  const withFuture = digestOf([...base, future(1), future(59)]);
  assert.equal(withFuture.newCount, plain.newCount, 'newCount (isNew)');
  assert.equal(withFuture.listed.length, plain.listed.length);
  assert.ok(!withFuture.listed.some((j) => j.company === 'Ristorante Futuro'), 'normalizeJob');
  assert.deepEqual(withFuture.growingProfessions, plain.growingProfessions);
  assert.deepEqual(withFuture.newEmployers, plain.newEmployers);
  // Il trend: tre annunci di una professione nuova a +1 minuto non la fanno comparire in crescita.
  const trendFuture = Array.from({ length: 6 }, (_, i) => job({ title: 'Cuoco di sala', company: `Trattoria ${i}`, hoursAgo: -1 / 60 }));
  assert.deepEqual(digestOf([...base, ...trendFuture]).growingProfessions, plain.growingProfessions, 'conteggio trend');
  // Un annuncio esattamente a `now` e' valido.
  assert.equal(digestOf([...base, job({ hoursAgo: 0 })]).newCount, plain.newCount + 1);
});

// ── Agenzie ──────────────────────────────────────────────────────────────────

test('agenzie: i datori che sono agenzie nei dati sono esclusi', () => {
  const agencies = [
    'fachkraft.ch GmbH', 'STA Personal AG', 'yellowshark AG', 'Adecco', 'Stellenpartner AG', 'Stellentreff AG',
    'Opus Personal AG, Zweigniederlassung Altdorf', 'Grischa Personal AG', 'Müntener & Thomas Personal- und Unternehmensberatung AG',
    'iPersonal AG', 'Accès Personnel SA', 'OK Job SA, succursale di Mendrisio', 'MediPersonal', 'AGAT ! Placements fixes et temporaires SA',
    'Michael Page', 'DEKRA Arbeit Schweiz AG', 'Randstad (Schweiz) AG', 'Manpower SA', 'leteam ressources humaines',
    'Opus Emploi SA', 'Nouvel Emploi SA', 'Hays (Schweiz) AG', 'Adecco Ressources Humaines SA', 'Point Service Interim SA',
  ];
  // Ogni agenzia citata nel commento di AGENCY_BRANDS e' nel filtro, anche senza parole di collocamento.
  agencies.push('Muster Temporärbüro AG', 'Beispiel Personalvermittlung GmbH', 'Exemple Stellenvermittlung AG', 'Arbeitsvermittlung Nord', 'Beispiel Personaldienste AG', 'Personalleistungen Süd', 'Travail Intérimaire SA', 'Interimaire Services', 'Lavoro temporaneo Ticino', 'Somministrazione Sud', 'Exemple Temporaire SA', 'Müntener & Thomas AG', 'Muntener & Thomas', 'Alfa Personal SA', 'AGAT Placements', 'Experis AG', 'Sorgeco SA', 'Uniman SA', 'Hotelis SA');
  for (const company of agencies) assert.equal(isAgencyEmployer({ company }), true, company);
  assert.equal(isAgencyEmployer({ company: 'Ospedale Regionale Personalamt Berna' }), false);
  assert.equal(isAgencyEmployer({ company: 'Qualcuno SA', companyKey: 'fachkraft' }), true, 'chiave del crawler dell\'agenzia');
});

test('agenzie: gli enti e le aziende dirette restano', () => {
  const direct = [
    'Coop Genossenschaft', 'Hôpital du Valais', 'Kantonsspital Graubünden', 'Stadt Zürich', 'Confederazione Svizzera',
    'Kantonales Personalamt Bern', 'Die Schweizerische Post', 'Spital Davos', 'Genossenschaft Migros Wallis', 'Rolex',
    'Spitalzentrum Biel / Centre hospitalier Bienne', 'Universität Bern', 'Hays-Bank AG',
  ];
  for (const company of direct) assert.equal(isAgencyEmployer({ company }), company === 'Hays-Bank AG', company);
});

// ── Soglia ───────────────────────────────────────────────────────────────────

// Un set integro e fresco, come lo restituisce fetchCantonJobsShard: conteggio uguale e `generatedAt` di 3 ore prima di NOW.
const FRESH_GENERATED_AT = new Date(NOW - 3 * HOUR).toISOString();
const trustedShard = (jobs, extra = {}) => ({ jobs, expected: jobs.length, generatedAt: FRESH_GENERATED_AT, shardGeneratedAt: null, rereads: 0, ...extra });
const fetchOf = (jobs, extra = {}) => async () => trustedShard(jobs, extra);
const pick = (jobs, extra = {}) => pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: fetchOf(jobs), ...extra });

test('soglia: con 11 annunci nuovi non di agenzia si salta con esito dichiarato, con 12 si pubblica', async () => {
  const eleven = await pick(freshJobs(11));
  assert.equal(eleven.ok, false);
  assert.equal(eleven.reason, 'below-threshold');
  assert.deepEqual(eleven.detail, { new: 11, required: JOBS_FORMAT_MIN_NEW, agencyExcluded: 0, windowHours: 48 });
  const twelve = await pick(freshJobs(12));
  assert.equal(twelve.ok, true);
  assert.equal(twelve.digest.newCount, 12);
});

test('soglia: le agenzie non contano ne\' nel conteggio ne\' nell\'elenco', async () => {
  const jobs = [...freshJobs(11), ...Array.from({ length: 20 }, () => job({ company: 'STA Personal AG', title: `Annuncio agenzia ${seq}` }))];
  const skipped = await pick(jobs);
  assert.equal(skipped.reason, 'below-threshold');
  assert.equal(skipped.detail.agencyExcluded, 20);
  const published = await pick([...jobs, job({ title: 'Unico annuncio in piu', company: 'Datore in piu' })]);
  assert.equal(published.ok, true);
  assert.equal(published.digest.newCount, 12);
  assert.ok(!published.sourceContent.includes('STA Personal'), 'l\'agenzia non compare nel contenuto');
});

test('soglia: «nuovo» e\' firstSeenAt nelle ultime 48 ore, non datePosted ne\' i campi mancanti', async () => {
  const jobs = [
    ...freshJobs(11),
    job({ hoursAgo: 49 }), // fuori finestra
    job({ hoursAgo: 3, extra: { firstSeenAt: new Date(NOW - 200 * HOUR).toISOString() } }), // datePosted recente, visto da giorni
    job({ hoursAgo: 3, extra: { firstSeenAt: undefined } }),
    job({ hoursAgo: 3, extra: { firstSeenAt: 'non una data' } }),
    job({ hoursAgo: -30 }), // nel futuro: dato rotto
  ];
  assert.equal((await pick(jobs)).reason, 'below-threshold');
  const ok = await pick([...jobs, job({ hoursAgo: 47 })]);
  assert.equal(ok.ok, true);
  assert.equal(ok.digest.newCount, 12);
});

test('soglia: i doppioni (stessa fonte e stesso id) contano una volta', async () => {
  const original = job({ title: 'Stesso titolo', company: 'Stesso datore', comune: 'Thun' });
  const dup = () => ({ ...original });
  // 10 distinti + 3 copie dello stesso annuncio = 11 annunci, non 13.
  const below = await pick([...freshJobs(10), dup(), dup(), dup()]);
  assert.equal(below.reason, 'below-threshold');
  assert.equal(below.detail.new, 11);
  // 11 distinti + 3 copie = 12: la copia vale una volta e la soglia e' raggiunta.
  const ok = await pick([...freshJobs(11), dup(), dup(), dup()]);
  assert.equal(ok.ok, true);
  assert.equal(ok.digest.newCount, 12);
});

test('soglia: un annuncio senza comune, datore o slug valido non entra', async () => {
  const jobs = [
    ...freshJobs(11),
    job({ extra: { addressLocality: 'Vallese', location: '' } }), // il cantone al posto del comune
    job({ company: '' }),
    job({ extra: { slug: '' } }),
    job({ extra: { slug: 'con spazi/e barre' } }),
    job({ title: 'x'.repeat(130) }),
  ];
  const r = await pick(jobs);
  assert.equal(r.reason, 'below-threshold');
  assert.equal(r.detail.new, 11, 'nessuno degli annunci incompleti e\' contato');
});

test('il dato e\' lo shard del cantone: nessuna lettura del file da 41 MB, UA descrittivo, set troncato rifiutato', async () => {
  const calls = [];
  const body = JSON.stringify(freshJobs(5));
  const getUrl = async (url, opts) => {
    calls.push({ url, opts });
    return url.includes('manifest.json')
      ? JSON.stringify({ generatedAt: '2026-12-05T09:00:00Z', byCanton: { BE: 5, GR: 100 }, sha256: { 'BE-it': sha256(body), 'GR-it': sha256(body) } })
      : body;
  };
  const shard = await fetchCantonJobsShard('BE', { getUrl });
  assert.equal(shard.jobs.length, 5);
  assert.deepEqual(calls.map((c) => c.url), [
    'https://cdn.frontaliereticino.ch/data/jobs-by-canton/manifest.json',
    'https://cdn.frontaliereticino.ch/data/jobs-by-canton/BE-it.json',
  ]);
  assert.ok(calls.every((c) => !c.url.includes('jobs-it-index')));
  // Non completo (hash giusto, conteggio sbagliato): il manifest dice 100, lo shard ne ha 5, anche dopo la rilettura.
  await assert.rejects(() => fetchCantonJobsShard('GR', { getUrl }), /non completo: 5 annunci contro 100/);
  // Cantone assente dal manifest.
  await assert.rejects(() => fetchCantonJobsShard('ZZ', { getUrl }), /manifest senza conteggio/);
  // Produzione che non risponde: e' un esito, non un'eccezione del run.
  const down = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: async () => { throw new Error('HTTP 403'); } });
  assert.deepEqual([down.ok, down.reason, down.detail], [false, 'shard-unavailable', 'HTTP 403']);
});

test('lo UA di rewire-fetch e\' descrittivo (la produzione risponde 403 a quello di Node)', async () => {
  const { REWIRE_FETCH_HEADERS } = await import('../scripts/lib/rewire-fetch.mjs');
  assert.match(REWIRE_FETCH_HEADERS['user-agent'], /^frontaliere-articles-rewire\/1 \(\+https:\/\/github\.com\//);
});

// ── Un articolo per giorno e per sezione, senza ripetere gli stessi annunci ──

test('un solo articolo del formato per sezione e giorno (ledger URL)', async () => {
  const jobs = freshJobs(14);
  const first = await pick(jobs);
  assert.equal(first.ok, true);
  const ledger = { [newsUrlKey(first.sourceUrl)]: makeLedgerEntry('articolo-di-oggi', NOW) };
  const second = await pick(jobs, { ledger });
  assert.deepEqual([second.ok, second.reason], [false, 'already-published-today']);
  // Il giorno dopo la chiave e' un'altra.
  const tomorrow = await pickJobsFormat({ section: 'canton-be', now: NOW + 24 * HOUR, fetchShard: fetchOf(jobs), ledger });
  assert.notEqual(tomorrow.reason, 'already-published-today');
});

test('dopo una pubblicazione la finestra riparte da li\': gli stessi annunci non si elencano due giorni di fila', async () => {
  const lastRun = NOW - 20 * HOUR;
  const ledger = { 'https://frontaliereticino.ch/cerca-lavoro-berna?nuovi=2026-12-04': makeLedgerEntry('ieri', lastRun) };
  assert.equal(lastJobsFormatRunMs(ledger), lastRun);
  assert.equal(lastJobsFormatRunMs({ 'https://esempio.ch/a': makeLedgerEntry('x', NOW) }), null);
  const old = Array.from({ length: 13 }, (_, i) => job({ title: `Visto ieri ${i}`, company: `Ieri ${i}`, hoursAgo: 30 + i }));
  const recent = freshJobs(12).map((j, i) => ({ ...j, firstSeenAt: new Date(NOW - (1 + i * 0.5) * HOUR).toISOString() }));
  const r = await pick([...old, ...recent], { ledger });
  assert.equal(r.ok, true);
  assert.equal(r.digest.newCount, 12, 'solo gli annunci comparsi dopo l\'ultima pubblicazione');
  assert.ok(r.digest.windowHours <= 21);
  assert.ok(!r.sourceContent.includes('Visto ieri'));
});

// ── Elenco e link ────────────────────────────────────────────────────────────

test('elenco: 8-15 offerte con comune, datore e link all\'annuncio sul sito; tetti per datore e comune', async () => {
  const jobs = [
    ...Array.from({ length: 10 }, (_, i) => job({ title: `Offerta Rossi ${i}`, company: 'Rossi SA', comune: 'Bern', hoursAgo: 1 + i * 0.1 })),
    ...freshJobs(20, { comuni: ['Thun', 'Biel/Bienne', 'Langenthal', 'Burgdorf', 'Spiez'] }),
  ];
  const r = await pick(jobs);
  assert.equal(r.ok, true);
  const { listed } = r.digest;
  assert.ok(listed.length >= JOBS_FORMAT_LIST_MIN && listed.length <= JOBS_FORMAT_LIST_MAX, `${listed.length} voci`);
  assert.ok(listed.filter((j) => j.company === 'Rossi SA').length <= 2, 'un datore non riempie l\'elenco');
  for (const j of listed) {
    assert.match(j.path, /^\/cerca-lavoro-berna\/[a-z0-9-]+\/$/, 'percorso della landing del cantone + slug');
    assert.ok(j.company && j.comune && j.title);
  }
  const lines = r.sourceContent.split('\n').filter((l) => /^\d+\. .* \| Datore: .* \| Comune: .* \| Comparso il: \d{4}-\d{2}-\d{2} \| Link: \/\S+$/.test(l));
  assert.equal(lines.length, listed.length);
});

test('landing: solo quelle che esistono in body-link-destinations.json (professione x cantone) e mai una di comune inventata', async () => {
  const jobs = [
    ...Array.from({ length: 6 }, (_, i) => job({ title: `Infermiere diplomato ${i}`, company: `Clinica ${i}`, comune: 'Thun', hoursAgo: 2 + i })),
    ...Array.from({ length: 4 }, (_, i) => job({ title: `Archeologo subacqueo ${i}`, company: `Museo ${i}`, comune: 'Bern', hoursAgo: 3 + i })),
    ...freshJobs(4),
  ];
  const r = await pick(jobs);
  assert.equal(r.ok, true);
  const pages = [...r.sourceContent.matchAll(/^- Pagina: (\/\S+)/gm)].map((m) => m[1]);
  assert.ok(pages.includes('/cerca-lavoro-berna/'));
  assert.ok(pages.includes('/lavoro-berna-infermiere/'), 'esiste BE/infermiere');
  for (const page of pages) {
    const known = DEST.cantonLanding.BE.it === page || Object.values(DEST.professionCantonLanding).some((q) => q.it === page);
    assert.ok(known, `${page} non e' nell'elenco verificato`);
  }
  assert.ok(!pages.some((p) => /archeolog/.test(p)));
});

test('canton-basilea: la chiave dello shard e\' BASILEA e la landing quella del gruppo', async () => {
  const r = await pickJobsFormat({ section: 'canton-basilea', now: NOW, fetchShard: async (key) => { assert.equal(key, 'BASILEA'); return trustedShard(freshJobs(13, { canton: 'BS' })); } });
  assert.equal(r.ok, true);
  assert.ok(r.sourceContent.includes('/cerca-lavoro-basilea/'));
  assert.deepEqual((await pickJobsFormat({ section: 'frontaliere', now: NOW, fetchShard: fetchOf([]) })).reason, 'unknown-canton');
});

// ── Parte variabile, ricavata dal dato ───────────────────────────────────────

const digestOf = (jobs, extra = {}) => buildJobsDigest({ jobs, shardKey: 'BE', now: NOW, destinations: DEST, ...extra });

test('comune dominante: dichiarato solo con quota e numero minimi', () => {
  const dominant = digestOf([...freshJobs(10, { comuni: ['Thun'] }), ...freshJobs(4, { comuni: ['Bern'] })]);
  assert.deepEqual([dominant.dominantComune.name, dominant.dominantComune.count], ['Thun', 10]);
  const spread = digestOf(freshJobs(16, { comuni: ['Thun', 'Bern', 'Biel', 'Spiez', 'Burgdorf', 'Langnau'] }));
  assert.equal(spread.dominantComune, null);
  assert.equal(spread.topComuni.length, 3);
  assert.match(buildJobsFormatSourceContent(spread), /Nessun comune domina/);
});

test('comune: il cantone al posto del comune e il CAP davanti si puliscono, le varianti bilingui si uniscono', () => {
  assert.equal(resolveComune({ addressLocality: 'Vallese', location: '2503 Biel' }), 'Biel');
  assert.equal(resolveComune({ addressLocality: 'Graubünden', location: 'Chur' }), 'Chur');
  assert.equal(resolveComune({ addressLocality: 'Bern' }), 'Bern', 'Bern e\' la citta\', non solo il cantone');
  assert.equal(resolveComune({ addressLocality: 'Wallis', location: '' }), '');
  const canon = buildComuneCanonicalizer(['Biel/Bienne', 'Biel', 'Bienne', 'Thun', 'Biel/Bienne']);
  assert.deepEqual(['Biel', 'Bienne', 'Biel/Bienne', 'Thun'].map(canon), ['Biel/Bienne', 'Biel/Bienne', 'Biel/Bienne', 'Thun']);
});

test('professioni in crescita: ultimi 7 giorni contro i 7 precedenti, dal titolo con la tassonomia', () => {
  const week = (title, count, startHours) => Array.from({ length: count }, (_, i) => job({ title: `${title} ${i % 2 ? 'diplomato' : 'diplomata'}`, company: `${title}-${startHours}-${i}`, hoursAgo: startHours + i }));
  const jobs = [
    ...week('Infermiere', 6, 2), // 6 questa settimana
    ...week('Infermiere', 2, 24 * 8), // 2 la precedente
    ...week('Cuoco', 4, 5), // 4 contro 0
    ...week('Elettricista', 3, 24 * 9), // solo la settimana prima: non cresce
    ...week('Autista', 2, 6), // sotto soglia (2 < 3)
  ];
  const d = digestOf(jobs);
  assert.deepEqual(d.growingProfessions.map((p) => [p.id, p.current, p.previous]), [['infermiere', 6, 2], ['cuoco', 4, 0]]);
  assert.equal(d.growingProfessions[0].landing, '/lavoro-berna-infermiere/');
  const text = buildJobsFormatSourceContent({ ...d, listed: d.listed });
  assert.match(text, /Infermiere: 6 contro 2/);
  assert.match(text, /annunci ancora attivi comparsi negli ultimi 7 giorni contro i 7 precedenti/);
});

test('datori nuovi: tutti i loro annunci attivi sono nella finestra e nessuna data e\' illeggibile', () => {
  const jobs = [
    ...freshJobs(12),
    job({ title: 'Cuoco', company: 'Nuova Azienda', hoursAgo: 3 }), job({ title: 'Cameriere', company: 'Nuova Azienda', hoursAgo: 4 }),
    job({ title: 'Cuoco', company: 'Azienda Storica', hoursAgo: 3 }), job({ title: 'Cameriere', company: 'Azienda Storica', hoursAgo: 24 * 20 }),
    job({ title: 'Cuoco', company: 'Azienda Incerta', hoursAgo: 3 }), job({ title: 'Cameriere', company: 'Azienda Incerta', hoursAgo: 3, extra: { firstSeenAt: 'boh' } }),
    job({ company: 'Opus Personal AG', hoursAgo: 3 }),
  ];
  const d = digestOf(jobs);
  const names = d.newEmployers.map((e) => e.name);
  assert.ok(names.includes('Nuova Azienda'));
  assert.deepEqual(d.newEmployers.find((e) => e.name === 'Nuova Azienda'), { name: 'Nuova Azienda', count: 2 });
  assert.ok(!names.includes('Azienda Storica') && !names.includes('Azienda Incerta') && !names.includes('Opus Personal AG'));
});

// ── Nessuna cifra inventata, mai stipendi ────────────────────────────────────

const numbersOf = (text) => new Set((String(text).match(/\d+/g) || []).map((t) => String(Number(t))));

test('nessuno stipendio nel contenuto: salaryMin/Max e valute non passano', async () => {
  const r = await pick(freshJobs(14).map((j, i) => ({ ...j, salaryMin: 61000 + i, salaryMax: 99000 + i })));
  assert.equal(r.ok, true);
  assert.ok(!/61\d{3}|99\d{3}|CHF|stipendio stimato/i.test(r.sourceContent.replace(/Nessuno stipendio, nessuna cifra in franchi[^\n]*/, '')));
  assert.doesNotMatch(r.headline, /\d{5}|CHF/);
});

test('nessuna cifra inventata: ogni numero del titolo e dei segnali e\' nel dato', async () => {
  const jobs = [...freshJobs(14), ...freshJobs(6, { comuni: ['Thun'] }).map((j) => ({ ...j, hoursAgo: 1 }))];
  const r = await pick(jobs);
  assert.equal(r.ok, true);
  const known = new Set([r.digest.newCount, r.digest.agencyNewCount, r.digest.listed.length, r.digest.windowHours, ...r.digest.topComuni.map((c) => c.count)].map(String));
  for (const n of numbersOf(r.headline)) assert.ok(known.has(n) || numbersOf(r.sourceContent).has(n), `cifra ${n} del titolo non e' nel dato`);
  // Le righe dei SEGNALI contengono solo conteggi calcolati dal dato.
  const signals = r.sourceContent.slice(r.sourceContent.indexOf('SEGNALI DAL DATO:'), r.sourceContent.indexOf('PAGINE DEL SITO'));
  const computed = new Set([r.digest.newCount, ...r.digest.topComuni.map((c) => c.count), r.digest.leaderProfession?.count, r.digest.dominantComune?.count,
    ...r.digest.growingProfessions.flatMap((p) => [p.current, p.previous]), ...r.digest.newEmployers.map((e) => e.count), 7].filter((n) => n !== undefined).map(String));
  // Le cifre dentro i NOMI del dato (datori, comuni) sono del dato.
  for (const name of [...r.digest.newEmployers.map((e) => e.name), ...r.digest.topComuni.map((c) => c.name)]) for (const n of numbersOf(name)) computed.add(n);
  for (const n of numbersOf(signals)) assert.ok(computed.has(n), `cifra ${n} nei segnali senza origine`);
});

/** L'elenco Markdown degli annunci del SOURCE CONTENT: titolo, datore e comune con il link all'annuncio (uguale in ogni lingua). */
function jobListOf(source) {
  const rows = [...source.matchAll(/^\d+\. (.*?) \| Datore: (.*?) \| Comune: (.*?) \| Comparso il: .*? \| Link: (\/\S+)$/gm)];
  return rows.map(([, title, company, comune, link]) => `- [${title}](${link}), ${company}, ${comune}`).join('\n');
}

function articleFrom(source, { extraBody = '', it = null } = {}) {
  const list = jobListOf(source);
  const body = it ?? `Questa settimana nel cantone compaiono nuovi annunci.\n\n${list}\n\nTutte le offerte sono sulla [pagina del cantone](/cerca-lavoro-berna/). ${extraBody}`;
  return { content: { it: { title: 'Nuovi annunci', excerpt: 'Un riepilogo.', body1: body, body2: 'Altro.' }, en: { title: 'New jobs', body1: `Jobs.\n\n${list}` } } };
}

test('verifica dell\'articolo: un articolo fedele al dato passa', async () => {
  const r = await pick(freshJobs(14));
  const verdict = verifyJobsFormatArticle(articleFrom(r.sourceContent, { extraBody: `Sono ${r.digest.newCount} annunci nuovi, mostrati ${r.digest.listed.length}.` }), r.sourceContent);
  assert.deepEqual(verdict, { applies: true, ok: true, violations: [] });
});

test('verifica dell\'articolo: cifra inventata, importo, link estraneo e link mancanti sono rifiutati', async () => {
  const r = await pick(freshJobs(14));
  const codes = (article) => verifyJobsFormatArticle(article, r.sourceContent).violations.map((v) => v.code);
  assert.deepEqual(codes(articleFrom(r.sourceContent, { extraBody: 'Sono 777 annunci.' })), ['number-not-in-source']);
  assert.ok(codes(articleFrom(r.sourceContent, { extraBody: 'Stipendio da CHF 85000.' })).includes('currency-amount'));
  assert.ok(codes(articleFrom(r.sourceContent, { extraBody: 'Vedi [qui](/cerca-lavoro-berna/annuncio-inventato/).' })).includes('foreign-link'));
  assert.ok(codes(articleFrom(r.sourceContent, { extraBody: 'Vedi [altro sito](https://www.esempio.ch/lavoro).' })).includes('foreign-link'));
  assert.ok(codes(articleFrom(r.sourceContent, { it: 'Ci sono nuovi annunci nel cantone ma nessun elenco.' })).includes('missing-job-links'));
  // Una cifra inventata in una traduzione e' rifiutata come in italiano.
  const translated = articleFrom(r.sourceContent);
  translated.content.de = { title: 'Neue Stellen', body1: 'Es gibt 5000 neue Stellen.' };
  assert.ok(verifyJobsFormatArticle(translated, r.sourceContent).violations.some((v) => v.detail.startsWith('de.body1')));
  // Azioni nav: e link alle pagine indicate sono ammessi.
  assert.deepEqual(codes(articleFrom(r.sourceContent, { extraBody: 'Prova il [calcolatore](nav:calculator).' })), []);
});

test('verifica dell\'articolo: su una fonte di un altro formato non si applica', () => {
  assert.deepEqual(verifyJobsFormatArticle({ content: { it: { body1: 'Sono 777 annunci CHF 1' } } }, 'testo di una notizia qualsiasi'), { applies: false, ok: true, violations: [] });
  assert.equal(verifyJobsFormatArticle({}, undefined).applies, false);
});

test('ammissione pre-LLM: il contenuto del formato supera il filtro sui token topici della sezione', async () => {
  const r = await pick(freshJobs(14));
  assert.ok(r.sourceContent.startsWith(JOBS_FORMAT_MARKER));
  assert.ok(r.sourceContent.length >= 200);
  assert.ok(buildCantonProfile('canton-be', {}).countAdmission(r.sourceContent) > 0);
});

// ── Anti-template fra cantoni ────────────────────────────────────────────────

test('anti-template: i titoli di due cantoni nello stesso giorno hanno scheletri diversi (Jaccard < 0,6)', async () => {
  const be = await pickJobsFormat({
    section: 'canton-be', now: NOW,
    fetchShard: fetchOf(freshJobs(20, { comuni: ['Bern', 'Thun'], canton: 'BE', title: (i) => (i % 3 ? `Infermiere ${i}` : `Cuoco ${i}`) })),
  });
  const gr = await pickJobsFormat({
    section: 'canton-gr', now: NOW,
    fetchShard: fetchOf(freshJobs(20, { comuni: ['Chur', 'Davos'], canton: 'GR', title: (i) => (i % 3 ? `Muratore ${i}` : `Elettricista ${i}`) })),
  });
  assert.ok(be.ok && gr.ok);
  const sim = jaccard(topicSkeleton(be.headline), topicSkeleton(gr.headline));
  assert.ok(sim < 0.6, `Jaccard ${sim.toFixed(2)}: ${be.headline} / ${gr.headline}`);
  // E il titolo di uno non e' un clone dell'articolo dell'altro (id = slug del titolo).
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  assert.equal(findTemplateClone({ keyword: gr.headline }, [{ id: slug(be.headline), section: 'canton-be' }]), null);
  // Le cifre e i nomi del titolo sono del dato di quel cantone.
  assert.match(gr.headline, /Chur|Davos/);
  assert.match(be.headline, /Bern|Thun/);
});

test('anti-template: la stessa cornice con il solo nome del cantone cambiato e\' un clone ed e\' scartata', () => {
  const frame = (canton) => `Lavoro nel canton ${canton}: 40 annunci nuovi`;
  assert.deepEqual([...topicSkeleton(frame('Berna'))], [...topicSkeleton(frame('Grigioni'))]);
  assert.ok(findTemplateClone({ keyword: frame('Grigioni') }, [{ id: 'lavoro-nel-canton-berna-40-annunci-nuovi', section: 'canton-be' }]));
});

test('anti-template: se la prima variante somiglia a un articolo di un altro cantone si passa alla successiva', () => {
  const d = digestOf(freshJobs(14));
  const variants = headlineVariants(d);
  assert.equal(new Set(variants).size, 3);
  const free = chooseHeadline(d, { section: 'canton-be' });
  assert.ok(variants.includes(free.headline) && free.clones.length === 0);
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const blocked = chooseHeadline(d, { section: 'canton-be', otherCantonArticles: [{ id: slug(free.headline), section: 'canton-gr' }] });
  assert.ok(blocked.headline && blocked.headline !== free.headline);
  assert.equal(blocked.clones[0].headline, free.headline);
  const all = chooseHeadline(d, { section: 'canton-be', otherCantonArticles: variants.map((v) => ({ id: slug(v), section: 'canton-gr' })) });
  assert.equal(all.headline, null);
});

test('anti-template: se ogni variante e\' un clone l\'esito dichiarato e\' template-clone', async () => {
  const jobs = freshJobs(14);
  const first = await pick(jobs);
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const others = headlineVariants(first.digest).map((v) => ({ id: slug(v), section: 'canton-gr' }));
  const r = await pick(jobs, { otherCantonArticles: others });
  assert.deepEqual([r.ok, r.reason], [false, 'template-clone']);
});

test('articoli degli altri cantoni: dai ledger di tutte le sezioni, entro 90 giorni, mai della sezione stessa', () => {
  const old = makeLedgerEntry('vecchio', NOW - 120 * 86_400_000);
  const ledgers = {
    'canton-be': { a: makeLedgerEntry('mio', NOW) },
    'canton-gr': { b: makeLedgerEntry('grigioni-oggi', NOW - HOUR), c: old, d: 'storico-senza-data' },
    frontaliere: { e: makeLedgerEntry('frontaliere-oggi', NOW) },
  };
  // Senza `ts` (stringa storica o voce senza data) l'eta' e' ignota: fuori dal confronto recente.
  ledgers['canton-gr'].f = { articleId: 'voce-senza-ts' };
  assert.deepEqual(recentOtherCantonArticles(ledgers, 'canton-be', { now: NOW }).map((a) => a.id), ['grigioni-oggi']);
});

test('URL fonte: landing del cantone con il giorno come parametro, chiave del ledger distinta per giorno', async () => {
  const r = await pick(freshJobs(13));
  assert.equal(r.sourceUrl, 'https://frontaliereticino.ch/cerca-lavoro-berna/?nuovi=2026-12-05');
  assert.notEqual(newsUrlKey(r.sourceUrl), newsUrlKey(jobsFormatSourceUrl({ ...r.digest, now: NOW + 24 * HOUR })));
});

// ── Giro 5 (PD-1c): set completo, espressioni numeriche, importi, guard per lingua ──

/**
 * Un getUrl che serve manifest e shard. `lengths` dice quanti annunci ha lo shard a ogni lettura (0 = prima,
 * 1 = rilettura); il manifest pubblica lo sha256 del corpo `hashIndex` (default l'ultimo, cioe' quello
 * "giusto"), o nessun hash con `noHash`. Il corpo di ogni lettura e' calcolato una volta, cosi' l'hash e'
 * quello dei byte serviti.
 */
function shardServer({ expected, lengths, hashIndex = lengths.length - 1, noHash = false, onGet = null, generatedAt = '2026-12-05T09:00:00Z' }) {
  const calls = [];
  const bodies = lengths.map((n) => JSON.stringify(freshJobs(n)));
  let reads = 0;
  const getUrl = async (url, opts) => {
    calls.push(url);
    if (onGet) await onGet(url, opts);
    if (url.includes('manifest.json')) {
      return JSON.stringify({
        ...(generatedAt === null ? {} : { generatedAt }),
        byCanton: { BE: expected },
        ...(noHash ? {} : { sha256: { 'BE-it': sha256(bodies[hashIndex]) } }),
      });
    }
    const body = bodies[Math.min(reads, bodies.length - 1)];
    reads += 1;
    return body;
  };
  return { getUrl, calls };
}

test('shard: il set deve essere COMPLETO, un annuncio in meno fa saltare il formato (nessuna tolleranza del 10%)', async () => {
  const short = shardServer({ expected: 100, lengths: [99] });
  const r = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: short.getUrl }) });
  assert.deepEqual([r.ok, r.reason], [false, 'shard-incomplete']);
  assert.deepEqual(r.detail, { shard: 'BE', actual: 99, expected: 100, rereads: 1 });
  // Letto due volte: manifest + shard, poi di nuovo manifest + shard (rilettura con parametro anti-cache).
  assert.equal(short.calls.length, 4);
  assert.ok(short.calls[2].includes('manifest.json?r=') && short.calls[3].includes('BE-it.json?r='));
  // Anche un set piu' lungo del manifest non e' quello promesso.
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl: shardServer({ expected: 5, lengths: [6] }).getUrl }), /non completo: 6 annunci contro 5/);
  // Un set uguale passa alla prima lettura, senza rilettura.
  const exact = shardServer({ expected: 14, lengths: [14] });
  const ok = await fetchCantonJobsShard('BE', { getUrl: exact.getUrl });
  assert.deepEqual([ok.jobs.length, ok.rereads, exact.calls.length], [14, 0, 2]);
});

test('shard: se la rilettura combacia (skew CDN fra due deploy) il set e\' completo; il log dichiara il deferimento', async () => {
  const skew = shardServer({ expected: 14, lengths: [10, 14] });
  const read = await fetchCantonJobsShard('BE', { getUrl: skew.getUrl, now: () => 1 });
  assert.deepEqual([read.jobs.length, read.rereads], [14, 1]);
  assert.ok(skew.calls[2].endsWith('manifest.json?r=1'));
  // create-article stampa il motivo (`shard-incomplete`) e il dettaglio: deferimento esplicito, il run prosegue.
  const block = CREATE_ARTICLE.slice(CREATE_ARTICLE.indexOf('const jobsGate = shouldRunJobsFormat({'), CREATE_ARTICLE.indexOf('// ── Phase 2: Evergreen fallback'));
  assert.match(block, /CANTON_JOBS_FORMAT_SKIPPED section=\$\{SECTION_NAME\} reason=\$\{jobsPick\.reason\}\$\{detail\}/);
});

test('elenco: i tetti per datore e per comune valgono sempre; se non bastano la lista resta corta e il formato salta', async () => {
  // 14 annunci tutti nello stesso comune: il tetto di 4 per comune lascia 4 annunci, sotto il minimo di 8.
  const oneComune = await pick(freshJobs(14, { comuni: ['Bern'] }));
  assert.deepEqual([oneComune.ok, oneComune.reason], [false, 'list-too-short']);
  assert.deepEqual(oneComune.detail, { listed: 4, required: JOBS_FORMAT_LIST_MIN });
  // Due comuni: 8 annunci, nessun comune oltre 4 e nessun datore oltre 2.
  const two = await pick(freshJobs(14, { comuni: ['Bern', 'Thun'] }));
  assert.equal(two.ok, true);
  const perComune = new Map();
  for (const j of two.digest.listed) perComune.set(j.comune, (perComune.get(j.comune) || 0) + 1);
  assert.ok([...perComune.values()].every((n) => n <= 4), JSON.stringify([...perComune]));
  assert.equal(two.digest.listed.length, 8);
});

test('espressioni numeriche: complete e normalizzate (intero, decimale, migliaia, segno, %, intervallo)', () => {
  const x = (text, locale) => numericExpressions(text, locale);
  assert.deepEqual(x('12 annunci, 6 nuovi'), ['12', '6']);
  assert.deepEqual(x('il 12,6% e il 12.6% e 12,60 %'), ['12.6%', '12.6%', '12.6%']);
  assert.deepEqual(x('12.6%', 'en'), ['12.6%']);
  assert.deepEqual(x("1'234 e 1 234 e 1.234 e 1.234.567"), ['1234', '1234', '1234', '1234567']);
  assert.deepEqual(x('1,234 e 1,234,567', 'en'), ['1234', '1234567']);
  assert.deepEqual(x('1,234 e 1.234,5'), ['1.234', '1234.5']);
  assert.deepEqual(x('da 12–15 e 8 - 9 e 80-100%'), ['12-15', '8-9', '80-100%']);
  assert.deepEqual(x('80% - 100%'), ['80-100%']);
  assert.deepEqual(x('(-3) e +5 e 12-15 non ha segno'), ['-3', '+5', '12-15']);
  assert.deepEqual(x('05 e 12.0 e 0,50'), ['5', '12', '0.5']);
  assert.deepEqual(x('dal 2026-12-05 09:00 al 05.12.2026'), ['2026', '12', '5', '9', '0', '5', '12', '2026']);
  assert.deepEqual(x(''), []);
  // I guard: solo i FATTI della fonte (conteggi, ore, giorni, date e nomi scritti per intero) autorizzano una cifra.
  const facts = 'Annunci nuovi di datori diretti (non di agenzie di collocamento): 12\nAnnunci mostrati nell\'elenco: 6';
  const verdict = (source, text, locale = 'it') => verifyJobsFormatArticle({ content: { [locale]: { body1: text } } }, `${JOBS_FORMAT_MARKER}\n${source}`).violations.filter((v) => v.code === 'number-not-in-source');
  assert.equal(verdict(facts, 'Il 12,6% dei posti.').length, 1);
  // «6 nuovi» associava 6 (gli annunci in elenco) alla misura sbagliata: con 12 nuovi e 6 in elenco e' un dato falso.
  assert.equal(verdict(facts, 'Sono 12 annunci e 6 nuovi.').length, 1);
  assert.equal(verdict(facts, 'Sono 12 nuovi annunci e 6 in elenco.').length, 0);
  assert.equal(verdict(facts, 'The share is 12.6%.', 'en').length, 1, 'una percentuale non e\' mai un fatto del formato');
  assert.equal(verdict(facts, 'Pensum 12-6.').length, 1, 'un intervallo non e\' mai un fatto');
  // I nomi del dato con cifre valgono solo scritti per intero.
  const named = `${facts}\n1. Elettricista 80-100% | Datore: Bau 2000 AG | Comune: Bern | Comparso il: 2026-12-05 | Link: /cerca-lavoro-berna/a/`;
  assert.equal(verdict(named, 'Cercano un Elettricista 80-100% da Bau 2000 AG.').length, 0);
  assert.equal(verdict(named, 'Pensum 80%.').length, 1);
  assert.equal(verdict(named, 'Pensum 100%.').length, 1);
  assert.equal(verdict(named, 'Fondata nel 2000.').length, 1);
});

test('importi: UN solo riconoscitore (moneyAmount), `Fr` con e senza punto, in entrambi gli ordini, con confini di parola', () => {
  for (const t of ['12 Fr', 'Fr 12', 'Fr. 12.50', 'fr. 12', 'SFr 12', 'sFr. 12', '12 SFr.', '12.–', '12.-', 'CHF 12', '12 CHF', '12 Franken',
    '12 franchi', '12 francs', '12 franc', 'Franc 12', '€ 12', '12 euro', 'EUR 12', '$12', '£ 9', 'USD 9', 'GBP 9', '12 Euro', 'Fr.12', '12 Fr.']) {
    assert.notEqual(moneyAmount(`Paga ${t} l'ora`), null, t);
    assert.equal(hasCurrencyAmount(`Paga ${t} l'ora`), true, t);
  }
  for (const t of ['Fr, Sa e So', 'Lunedi fino a Fr', 'Fr Friburgo', 'Fribourg Fr.', 'Dal 12 Friburgo', 'Ci sono 12 francesi', '12 anni', 'Fr', 'Fr. Muller', 'Il 12.', 'Sono 3.-ottimi', 'Dal 5.–7 dicembre'.replace('.–', '.–')]) {
    assert.equal(moneyAmount(t), null, t);
  }
  assert.equal(moneyAmount('Paga 12 Fr l\'ora'), '12 Fr');
  // Il guard usa lo stesso riconoscitore: `12 Fr` in una traduzione e' un importo.
  const v = verifyJobsFormatArticle({ content: { de: { body1: 'Lohn: 12 Fr pro Stunde, ab 12.' } } }, `${JOBS_FORMAT_MARKER}\n12`);
  assert.ok(v.violations.some((x) => x.code === 'currency-amount' && x.detail.startsWith('de.body1')), JSON.stringify(v));
});

test('link: il minimo di annunci linkati si conta per OGNI lingua presente (una traduzione senza link e\' rifiutata)', async () => {
  const r = await pick(freshJobs(14));
  const list = jobListOf(r.sourceContent);
  const full = articleFrom(r.sourceContent);
  full.content.de = { title: 'Neue Stellen', body1: `Neue Stellen im Kanton.\n\n${list}` };
  full.content.fr = { title: 'Nouveaux emplois', body1: `Nouveaux emplois.\n\n${list}` };
  assert.deepEqual(verifyJobsFormatArticle(full, r.sourceContent), { applies: true, ok: true, violations: [] });
  const noDe = structuredClone(full);
  noDe.content.de.body1 = 'Neue Stellen im Kanton, ohne Liste.';
  const v = verifyJobsFormatArticle(noDe, r.sourceContent);
  assert.deepEqual(v.violations.map((x) => [x.code, x.detail.split(':')[0]]), [['missing-job-links', 'de']]);
  // Un solo link in fr (sotto il minimo di 8): rifiutata anche li'.
  const fewFr = structuredClone(full);
  fewFr.content.fr.body1 = `Nouveaux emplois.\n\n${list.split('\n').slice(0, 3).join('\n')}`;
  assert.deepEqual(verifyJobsFormatArticle(fewFr, r.sourceContent).violations.map((x) => x.code), ['missing-job-links']);
  // Anche il guard finale vale per ogni lingua.
  assert.equal(verifyJobsFormatArticle(noDe, r.sourceContent, { final: true }).ok, false);
});

test('fonte autosufficiente: con il contenuto fornito fetchPageContent non fa la GET (e il formato lavori lo dichiara)', async () => {
  const start = CREATE_ARTICLE.indexOf('async function fetchPageContent(');
  const end = CREATE_ARTICLE.indexOf('// ── Date filtering:', start);
  assert.ok(start !== -1 && end > start);
  let networkCalls = 0;
  const fetchPage = new Function('fetchWithRefTimeout', 'sourcePageFetchHeaders', 'safeSignalSourceUrlForLog', 'safeSignalDiagnosticTextForLog', `
    let lastSourcePublishedAt = '', lastSourcePageTitle = '';
    let pendingCantonSourceContent = '', pendingCantonSourcePublishedAt = '', pendingCantonSourceTitle = '';
    let pendingCantonSourceLead = '', pendingCantonSourcePaywall = '';
    ${CREATE_ARTICLE.slice(start, end)}
    return async (url, sourceContext, content) => {
      pendingCantonSourceContent = content;
      pendingCantonSourceTitle = sourceContext.headline;
      const result = await fetchPageContent(url, sourceContext);
      return { result, publishedAt: lastSourcePublishedAt, title: lastSourcePageTitle };
    };
  `)(() => { networkCalls += 1; throw new Error('GET inattesa'); }, () => ({}), (u) => u, (t) => t);
  const content = `${JOBS_FORMAT_MARKER}\n${'riga di dato '.repeat(30)}`;
  const flagged = await fetchPage('https://frontaliereticino.ch/cerca-lavoro-berna/?nuovi=2026-12-05', { _cantonSourceSelfContained: true, headline: 'Titolo' }, content);
  assert.deepEqual([flagged.result, flagged.title, networkCalls], [content, 'Titolo', 0]);
  // Senza la dichiarazione (fonti CMS) la GET resta: la pagina serve a data e titolo.
  const plain = await fetchPage('https://frontaliereticino.ch/x/', { headline: 'Titolo' }, content);
  assert.equal(networkCalls, 1);
  assert.equal(plain.result, content);
  // Il blocco del formato annunci la dichiara.
  assert.match(CREATE_ARTICLE, /_cantonSourceContent: jobsPick\.sourceContent,\n\s+_cantonSourceSelfContained: true,/);
});

// ── Giro 6 (PD-1d): identita' della build provata dal contenuto, scadenza unica ──

test('hash: sha256 dei byte letti uguale a quello del manifest e conteggio uguale = set completo, nessuna rilettura', async () => {
  const exact = shardServer({ expected: 14, lengths: [14] });
  const ok = await fetchCantonJobsShard('BE', { getUrl: exact.getUrl });
  assert.deepEqual([ok.jobs.length, ok.rereads, exact.calls.length], [14, 0, 2]);
});

test('hash: diverso alla prima lettura e uguale alla rilettura = ok con rereads 1 (skew CDN)', async () => {
  // Stesso totale (14), contenuto di un altro deploy: il conteggio da solo non se ne accorgerebbe.
  const skew = shardServer({ expected: 14, lengths: [14, 14], hashIndex: 1 });
  const read = await fetchCantonJobsShard('BE', { getUrl: skew.getUrl, now: () => 7 });
  assert.deepEqual([read.jobs.length, read.rereads, skew.calls.length], [14, 1, 4]);
  assert.ok(skew.calls[2].endsWith('manifest.json?r=7') && skew.calls[3].endsWith('BE-it.json?r=7'));
});

test('hash: diverso due volte = shard-unavailable con causa hash-mismatch, anche con il conteggio giusto', async () => {
  // Conteggio uguale (14), ma il contenuto servito non e' mai quello dichiarato dal manifest.
  const body = JSON.stringify(freshJobs(14));
  const calls = [];
  const getUrl = async (url) => {
    calls.push(url);
    return url.includes('manifest.json')
      ? JSON.stringify({ byCanton: { BE: 14 }, sha256: { 'BE-it': sha256('un altro deploy') } })
      : body;
  };
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl }), (e) => e.cause === 'hash-mismatch' && e.detail.rereads === 1);
  assert.equal(calls.length, 4, 'una sola rilettura: manifest + shard, poi di nuovo manifest + shard');
  const r = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl }) });
  assert.deepEqual([r.ok, r.reason, r.cause], [false, 'shard-unavailable', 'hash-mismatch']);
  assert.equal(r.detail.cause, 'hash-mismatch');
  assert.equal(r.detail.shard, 'BE');
});

test('hash: manifest senza sha256 = shard-unavailable con causa manifest-senza-hash, fail-closed (niente ripiego sul conteggio)', async () => {
  const old = shardServer({ expected: 14, lengths: [14], noHash: true });
  const r = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: old.getUrl }) });
  assert.deepEqual([r.ok, r.reason, r.cause], [false, 'shard-unavailable', 'manifest-senza-hash']);
  assert.deepEqual(old.calls.length, 1, 'nemmeno lo shard viene scaricato, ne\' riletto');
  // Manifest con sha256 ma senza la chiave di QUESTO shard: stessa causa.
  const other = async (url) => (url.includes('manifest.json')
    ? JSON.stringify({ byCanton: { BE: 14 }, sha256: { 'GR-it': sha256('x') } })
    : '[]');
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl: other }), (e) => e.cause === 'manifest-senza-hash');
  // Un valore che non e' uno sha256 esadecimale non vale come hash.
  const bad = async (url) => (url.includes('manifest.json') ? JSON.stringify({ byCanton: { BE: 14 }, sha256: { 'BE-it': 'abc' } }) : '[]');
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl: bad }), (e) => e.cause === 'manifest-senza-hash');
});

test('hash: la chiave del manifest e\' quella del sito, cantone e lingua senza .json (cantonShardFileName)', async () => {
  const seenKeys = [];
  const body = JSON.stringify(freshJobs(3));
  const getUrl = async (url) => (url.includes('manifest.json')
    ? JSON.stringify({ byCanton: { GR: 3 }, get sha256() { return new Proxy({ 'GR-de': sha256(body) }, { get(t, k) { seenKeys.push(k); return t[k]; } }); } })
    : body);
  const read = await fetchCantonJobsShard('GR', { getUrl, locale: 'de' });
  assert.deepEqual([read.jobs.length, seenKeys.includes('GR-de')], [3, true]);
  assert.ok(!seenKeys.some((k) => String(k).endsWith('.json')));
});

test('budget: scadenza unica per lettura e rilettura insieme, ogni GET riceve min(timeout, tempo restante)', async () => {
  let clock = 1_000;
  const seen = [];
  // Ogni GET consuma 50 s di orologio: il primo ha 120 s, il secondo 70 s, il terzo 20 s, il quarto non parte.
  const slow = shardServer({
    expected: 14, lengths: [14, 14], hashIndex: 1,
    onGet: async (url, opts) => { seen.push(opts.timeoutMs); clock += 50_000; },
  });
  await assert.rejects(
    () => fetchCantonJobsShard('BE', { getUrl: slow.getUrl, now: () => clock }),
    (e) => e.cause === 'budget' && e.detail.shard === 'BE',
  );
  assert.deepEqual(seen, [30_000, 30_000, 20_000], 'tre GET: 30 s, 30 s e il resto (20 s); il quarto non parte');
  // Con meno di 30 s di resto il timeout si accorcia.
  clock = 1_000; seen.length = 0;
  const tight = shardServer({
    expected: 14, lengths: [14, 14], hashIndex: 1, onGet: async (url, opts) => { seen.push(opts.timeoutMs); clock += 40_000; },
  });
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl: tight.getUrl, now: () => clock, budgetMs: 70_000 }), (e) => e.cause === 'budget');
  assert.deepEqual(seen, [30_000, 15_000], 'la prima lettura usa al massimo meta\' del resto a ogni GET: 30 s di resto danno 15 s; il terzo non parte');
  clock = 1_000; seen.length = 0;
  const shortTail = shardServer({ expected: 14, lengths: [14], onGet: async (url, opts) => { seen.push(opts.timeoutMs); clock += 20_000; } });
  await fetchCantonJobsShard('BE', { getUrl: shortTail.getUrl, now: () => clock, budgetMs: 50_000 });
  assert.deepEqual(seen, [25_000, 15_000]);
  clock = 1_000; seen.length = 0;
  const shrinking = shardServer({ expected: 14, lengths: [14], onGet: async (url, opts) => { seen.push(opts.timeoutMs); clock += 25_000; } });
  await fetchCantonJobsShard('BE', { getUrl: shrinking.getUrl, now: () => clock, budgetMs: 40_000 });
  assert.deepEqual(seen, [20_000, 7_500], 'meta\' del resto a ogni GET della prima lettura');
  assert.equal(JOBS_FORMAT_TOTAL_BUDGET_MS, 120_000);
});

test('budget: un GET che non risponde viene tagliato alla scadenza e il formato salta con causa budget', async () => {
  const hang = async () => new Promise(() => {});
  const r = await pickJobsFormat({
    section: 'canton-be', now: NOW,
    fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: hang, budgetMs: 30 }),
  });
  assert.deepEqual([r.ok, r.reason, r.cause], [false, 'shard-unavailable', 'budget']);
});

// ── PD-1e: fatti numerici, una sola deduplicazione, ts futuri, budget, agenzie ─

const numberViolations = (source, text, locale = 'it') => verifyJobsFormatArticle({ content: { [locale]: { body1: `${text}\n\n${jobListOf(source)}` } } }, source)
  .violations.filter((v) => v.code === 'number-not-in-source').map((v) => v.detail);

const dateViolations = (source, text, locale = 'it') => verifyJobsFormatArticle({ content: { [locale]: { body1: `${text}\n\n${jobListOf(source)}` } } }, source)
  .violations.filter((v) => v.code === 'date-not-in-source').map((v) => v.detail);

test('fatti numerici: 8 offerte nello shard e newCount 3, «8 nuovi annunci» e\' rifiutato, «3 nuovi annunci» passa', () => {
  const jobs = [
    ...Array.from({ length: 3 }, (_, i) => job({ title: `Cuoco ${'ABC'[i]}`, company: `Fresca ${i}`, hoursAgo: 3 + i })),
    ...Array.from({ length: 5 }, (_, i) => job({ title: `Cameriere ${'ABCDE'[i]}`, company: `Vecchia ${i}`, hoursAgo: 24 * 10 + i })),
  ];
  const digest = digestOf(jobs);
  assert.equal(digest.newCount, 3);
  assert.equal(digest.shardTotal, 8);
  const source = buildJobsFormatSourceContent(digest);
  assert.deepEqual(numberViolations(source, 'Compaiono 8 nuovi annunci.'), ['it.body1: 8']);
  assert.deepEqual(numberViolations(source, 'Compaiono 3 nuovi annunci.'), []);
  // Gli indici dell\'elenco (1, 2, 3 per riga) non sono fatti: «2 nuovi annunci» con 3 nuovi e' un numero inventato.
  assert.deepEqual(numberViolations(source, 'Compaiono 2 nuovi annunci.'), ['it.body1: 2']);
  // La durata e' un fatto in ORE, non un conteggio di annunci.
  assert.deepEqual(numberViolations(source, `Negli ultimi ${digest.windowHours} nuovi annunci.`), [`it.body1: ${digest.windowHours}`]);
  assert.deepEqual(numberViolations(source, `Nelle ultime ${digest.windowHours} ore.`), []);
  assert.deepEqual(numberViolations(source, 'Nelle ultime 47 ore.'), ['it.body1: 47']);
});

test('fatti numerici: le componenti di una data della fonte non sono numeri liberi, la data intera si', () => {
  const jobs = Array.from({ length: 3 }, (_, i) => job({ title: `Cuoco ${'ABC'[i]}`, company: `Fresca ${i}`, hoursAgo: 3 + i }));
  const source = buildJobsFormatSourceContent(digestOf(jobs));
  assert.match(source, /letto il 2026-12-05 12:00 \(UTC\)/);
  // «12 nuovi annunci» e «5 nuovi annunci» passavano per le componenti di 2026-12-05 12:00.
  assert.deepEqual(numberViolations(source, 'Sono 12 nuovi annunci.'), ['it.body1: 12']);
  assert.deepEqual(numberViolations(source, 'Sono 5 nuovi annunci.'), ['it.body1: 5']);
  assert.deepEqual(numberViolations(source, 'Sono 2026 nuovi annunci.'), ['it.body1: 2026']);
  // Una data scritta nel testo che non e' quella della fonte e' una DATA inventata (le sue cifre non sono mai conteggi).
  assert.deepEqual(numberViolations(source, 'Dal 12.03.2026 compaiono 3 nuovi annunci.'), []);
  assert.deepEqual(dateViolations(source, 'Dal 12.03.2026 compaiono 3 nuovi annunci.'), ['it.body1: 12.03.2026']);
  // La data intera della fonte, in ogni forma e lingua, e' ammessa.
  for (const text of ['Dal 2026-12-05 compaiono 3 nuovi annunci.', 'Il 05.12.2026 alle 12:00.', 'Il 5 dicembre 2026.', 'Il 5 dicembre, alle 12:00.',
    'On December 5, 2026.', 'On 5 December.', 'Am 5. Dezember 2026.', 'Le 5 décembre 2026.', 'Le 6 décembre et le 5 décembre.']) {
    assert.deepEqual(numberViolations(source, text), [], text);
    // «6 décembre» non e' una data della fonte: solo quella riga ha una violazione.
    assert.deepEqual(dateViolations(source, text), text.startsWith('Le 6') ? ['it.body1: 6 décembre'] : [], text);
  }
  // Una data che il dato non indica (6 dicembre) e' rifiutata, come data.
  assert.deepEqual(numberViolations(source, 'Il 6 dicembre 2026.'), []);
  assert.deepEqual(dateViolations(source, 'Il 6 dicembre 2026.'), ['it.body1: 6 dicembre 2026']);
});

test('fatti numerici: ogni fatto ha il suo tipo e i nomi con cifre valgono solo per intero', () => {
  const week = (title, count, startHours) => Array.from({ length: count }, (_, i) => job({ title: `${title} ${i % 2 ? 'diplomato' : 'diplomata'}`, company: `${title}-${startHours}-${i}`, hoursAgo: startHours + i }));
  const digest = digestOf([...week('Infermiere', 6, 2), ...week('Infermiere', 2, 24 * 8), ...week('Cuoco', 4, 5), job({ title: 'Elettricista 80-100%', company: 'Bau 2000 AG', hoursAgo: 4 })]);
  const source = buildJobsFormatSourceContent(digest);
  const facts = jobsFormatFacts(source);
  // I conteggi del digest sono tutti nei fatti; ore e giorni sono a parte; le date solo quelle indicate.
  for (const n of [digest.newCount, digest.agencyNewCount, digest.listed.length, digest.leaderProfession.count, ...digest.growingProfessions.flatMap((p) => [p.current, p.previous]), ...digest.topComuni.map((c) => c.count)]) {
    assert.ok(facts.counts.has(String(n)), `conteggio ${n}`);
  }
  assert.equal(digest.windowHours, 48);
  assert.deepEqual([...facts.hours].sort((a, b) => a - b), ['48', '168', '336']);
  assert.deepEqual([...facts.days].sort((a, b) => a - b), ['2', '7', '14']);
  assert.deepEqual([...facts.weeks].sort(), ['1', '2']);
  assert.deepEqual([...facts.years], ['2026']);
  assert.ok(facts.dates.has('2026-12-05') && facts.times.has('12:00'));
  assert.deepEqual(facts.names.filter((n) => /Bau|Elettricista/.test(n)).sort(), ['Bau 2000 AG', 'Elettricista 80-100%']);
  assert.equal(facts.counts.has('2000'), false, 'la cifra di un nome non e\' un conteggio');
  assert.equal(facts.counts.has('100'), false);
  // Unita': i giorni non sono ore ne' conteggi.
  assert.deepEqual(numbersNotInFacts('Negli ultimi 7 giorni, in 7 ore, 7 annunci.', 'it', facts), ['7']);
  assert.deepEqual(numbersNotInFacts('Negli ultimi 7 giorni contro i 7 giorni prima.', 'it', facts), []);
  assert.deepEqual(numbersNotInFacts('Elettricista 80-100% da Bau 2000 AG.', 'it', facts), []);
  assert.deepEqual(numbersNotInFacts('Elettricista 80% da Bau 2000.', 'it', facts), ['80%', '2000']);
});

test('deduplicazione unica: lo stesso annuncio due volte non cambia conteggi, trend, soglie ne\' datori nuovi', () => {
  const week = (title, count, startHours) => Array.from({ length: count }, (_, i) => job({ title: `${title} ${i % 2 ? 'diplomato' : 'diplomata'}`, company: `${title}-${startHours}-${i}`, hoursAgo: startHours + i }));
  // Cuoco: solo 2 annunci distinti (sotto la soglia di crescita di 3); il doppione ne farebbe 3.
  const clean = [...week('Infermiere', 6, 2), ...week('Infermiere', 2, 24 * 8), ...week('Cuoco', 2, 5)];
  const twin = (raw) => ({ ...raw });
  const doubled = [...clean, twin(clean[0]), twin(clean[6]), twin(clean[9])];
  const a = digestOf(clean);
  const b = digestOf(doubled);
  assert.deepEqual(a.growingProfessions.map((p) => [p.id, p.current, p.previous]), [['infermiere', 6, 2]]);
  for (const key of ['newCount', 'agencyNewCount', 'growingProfessions', 'newEmployers', 'leaderProfession', 'topComuni', 'dominantComune', 'topEmployer']) {
    assert.deepEqual(b[key], a[key], key);
  }
  assert.deepEqual(b.listed.map((j) => j.title), a.listed.map((j) => j.title));
  // Le agenzie sono contate una volta sola.
  const agency = job({ title: 'Cuoco', company: 'Opus Personal AG', hoursAgo: 3 });
  assert.equal(digestOf([...clean, agency, twin(agency)]).agencyNewCount, 1);
  // Lo stesso annuncio visto sia oggi sia 20 giorni fa non e' nuovo (vince la comparsa piu' vecchia), in qualunque ordine.
  const seenBefore = job({ title: 'Magazziniere', company: 'Ricorrente SA', hoursAgo: 3 });
  const old = { ...twin(seenBefore), firstSeenAt: new Date(NOW - 20 * 24 * HOUR).toISOString() };
  for (const order of [[seenBefore, old], [old, seenBefore]]) {
    assert.equal(digestOf([...clean, ...order]).newCount, a.newCount);
  }
  // Un doppione incompleto (senza slug) non toglie l\'annuncio valido dall\'elenco.
  const broken = { ...twin(clean[0]), slug: '' };
  assert.equal(digestOf([...clean, broken]).newCount, a.newCount);
  assert.equal(digestOf([broken, ...clean]).newCount, a.newCount);
});

test('ts futuro nel ledger: sinceMs limitato a now, con segnalazione, e la finestra non resta chiusa dopo', async () => {
  const future = NOW + 3 * HOUR;
  const ledger = { 'https://frontaliereticino.ch/cerca-lavoro-berna?nuovi=2026-12-06': makeLedgerEntry('x', future) };
  const seen = [];
  assert.equal(lastJobsFormatRunMs(ledger, { now: NOW, onFuture: (f) => seen.push(f) }), NOW);
  assert.deepEqual(seen.map((f) => [f.ts, f.now]), [[future, NOW]]);
  assert.equal(lastJobsFormatRunMs(ledger), future, 'senza now il valore e\' quello del ledger');
  // Una voce passata e una futura: vince now, non il futuro.
  const mixed = { ...ledger, 'https://frontaliereticino.ch/cerca-lavoro-berna?nuovi=2026-12-03': makeLedgerEntry('y', NOW - 40 * HOUR) };
  assert.equal(lastJobsFormatRunMs(mixed, { now: NOW }), NOW);
  // pickJobsFormat scrive il log e non pubblica un articolo su una finestra vuota (esito dichiarato).
  const logs = [];
  const r = await pick(freshJobs(14), { ledger, log: (line) => logs.push(line) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'below-threshold');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /ts nel futuro nel ledger/);
});

test('budget: la prima lettura non puo\' consumare tutto, un GET muto e\' tagliato a meta\' del budget', async () => {
  const seen = [];
  const hang = async (url, opts) => { seen.push(opts.timeoutMs); return new Promise(() => {}); };
  const started = Date.now();
  await assert.rejects(() => fetchCantonJobsShard('BE', { getUrl: hang, budgetMs: 400 }), (e) => e.cause === 'budget');
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 330, `tagliato a ~200 ms, non a 400: ${elapsed} ms`);
  assert.ok(seen[0] <= 200, `timeout del primo GET ${seen[0]}`);
});

test('agenzie: un\'azienda con un ufficio del personale resta diretta, le forme delle agenzie no', () => {
  for (const company of ['Muster AG, Personalabteilung', 'Beispiel GmbH Personalwesen', 'Kantonales Personalamt Bern', 'Stadt Zürich, Personaldienst', 'Personalrestaurant Mensa SA']) {
    assert.equal(isAgencyEmployer({ company }), false, company);
  }
  for (const company of ['XY Personalvermittlung AG', 'Beispiel Personaldienstleistungen GmbH', 'Muster Personalberatung AG', 'Alfa Personal SA', 'Personalleasing Nord', 'Beispiel Personalverleih AG']) {
    assert.equal(isAgencyEmployer({ company }), true, company);
  }
});

// ── PD-1e, ritocco: anni, durate e mesi abbreviati sono fatti tipizzati del dato ─

const growthSource = () => {
  const week = (title, count, startHours) => Array.from({ length: count }, (_, i) => job({ title: `${title} ${i % 2 ? 'diplomato' : 'diplomata'}`, company: `${title}-${startHours}-${i}`, hoursAgo: startHours + i }));
  return buildJobsFormatSourceContent(digestOf([...week('Infermiere', 6, 2), ...week('Infermiere', 2, 24 * 8), ...week('Cuoco', 4, 5)]));
};
const plainSource = () => buildJobsFormatSourceContent(digestOf(['Cuoco', 'Infermiere', 'Muratore'].map((title, i) => job({ title, company: `Fresca ${i}`, hoursAgo: 3 + i }))));

test('anno da solo: ammesso se e\' l\'anno di una data del dato dopo una preposizione, ogni altro anno resta rifiutato', () => {
  const source = plainSource();
  for (const text of ['Compaiono annunci nel 2026.', 'Dal 2026 i dati.', 'In 2026 there are jobs.', 'Im Jahr 2026 neue Stellen.', 'Depuis 2026.', 'Nell\'anno 2026.']) {
    assert.deepEqual(numberViolations(source, text), [], text);
  }
  assert.deepEqual(numberViolations(source, 'Compaiono annunci nel 2025.'), ['it.body1: 2025'], 'un anno diverso da quelli del dato');
  assert.deepEqual(numberViolations(source, 'Compaiono 2026 annunci.'), ['it.body1: 2026'], 'un anno non e\' un conteggio');
  assert.deepEqual(numberViolations(source, 'Annunci 2026 nuovi.'), ['it.body1: 2026'], 'senza preposizione non e\' un anno');
  assert.deepEqual(numberViolations(source, 'Nel 2027 arriveranno.'), ['it.body1: 2027']);
});

test('durata: ammessa solo se e\' la finestra del dato o il confronto dichiarato, con unita\' e conversione intere', () => {
  const source = growthSource();
  for (const text of ['Negli ultimi 7 giorni.', 'Nelle ultime 48 ore.', 'In 2 giorni.', 'Nelle ultime 2 settimane.', 'In 1 settimana.', 'Negli ultimi 14 giorni.', 'In 168 ore.', 'In the last 2 weeks and 7 days.', 'In den letzten 14 Tagen und 2 Wochen.', 'Ces 2 semaines.']) {
    assert.deepEqual(numberViolations(source, text), [], text);
  }
  assert.deepEqual(numberViolations(source, 'Nelle ultime 3 settimane.'), ['it.body1: 3']);
  assert.deepEqual(numberViolations(source, 'Negli ultimi 5 giorni.'), ['it.body1: 5']);
  assert.deepEqual(numberViolations(source, 'Nelle ultime 24 ore.'), ['it.body1: 24']);
  assert.deepEqual(numberViolations(source, 'Nelle ultime 2 ore.'), ['it.body1: 2'], 'giorni e ore non si scambiano');
  // Senza la sezione di crescita il dato non dichiara ne' 7 giorni ne' settimane; resta la finestra di 48 ore (2 giorni).
  const plain = plainSource();
  assert.deepEqual(numberViolations(plain, 'Nelle ultime 48 ore, cioe\' 2 giorni.'), []);
  assert.deepEqual(numberViolations(plain, 'Nelle ultime 2 settimane.'), ['it.body1: 2']);
  assert.deepEqual(numberViolations(plain, 'Negli ultimi 7 giorni.'), ['it.body1: 7']);
});

test('mesi abbreviati: ammessi solo dentro una data intera del dato, nelle quattro lingue', () => {
  const source = plainSource();
  for (const text of ['Il 5 dic. compaiono 3 nuovi annunci.', 'Il 5 dic compaiono 3 nuovi annunci.', 'Le 5 déc. 3 nouvelles annonces.', 'On Dec 5 and Dec. 5, 2026.', 'Am 5. Dez. 3 neue Stellen.', 'On 5 Dec.', 'Le 5 déc 2026.']) {
    assert.deepEqual(numberViolations(source, text), [], text);
  }
  assert.deepEqual(dateViolations(source, 'Il 6 dic. compaiono 3 nuovi annunci.'), ['it.body1: 6 dic.']);
  assert.deepEqual(dateViolations(source, 'On Dec 6.'), ['it.body1: Dec 6']);
  assert.deepEqual(dateViolations(source, 'Am 6. Dez.'), ['it.body1: 6. Dez.']);
  // Un mese abbreviato senza il giorno del dato non autorizza la cifra: 5 gen. non e' la data della run.
  assert.deepEqual(dateViolations(source, 'Il 5 gen. compaiono 3 nuovi annunci.'), ['it.body1: 5 gen.']);
  // Le cifre di una data non diventano mai numeri liberi: la data rifiutata e' una sola violazione, di data.
  for (const text of ['Il 6 dic. compaiono 3 nuovi annunci.', 'On Dec 6.', 'Am 6. Dez.', 'Il 5 gen. compaiono 3 nuovi annunci.']) {
    assert.deepEqual(numberViolations(source, text), [], text);
  }
});

// ── PD-1f: date atomiche, freschezza del dato, allowlist del linker, budget prima del fetch ──

const sourceAt = (nowMs, n = 12) => {
  // Annunci comparsi 2-7,5 ore prima di `nowMs` (job() li data rispetto a NOW).
  const jobs = freshJobs(n).map((j) => ({ ...j, firstSeenAt: new Date(Date.parse(j.firstSeenAt) + (nowMs - NOW)).toISOString(), datePosted: new Date(Date.parse(j.datePosted) + (nowMs - NOW)).toISOString() }));
  const digest = buildJobsDigest({ jobs, shardKey: 'BE', now: nowMs, destinations: DEST });
  assert.equal(digest.newCount, n);
  return buildJobsFormatSourceContent(digest);
};

test('date: «12 dicembre» non nel dato e\' rifiutato come DATA anche con 12 annunci (le sue cifre non sono il conteggio 12)', () => {
  const source = sourceAt(NOW, 12); // dato letto il 2026-12-05: nessun 12 dicembre
  assert.match(source, /Annunci nuovi di datori diretti[^\n]*: 12\n/);
  assert.deepEqual(numberViolations(source, 'Compaiono 12 nuovi annunci.'), []);
  assert.deepEqual(dateViolations(source, 'Compaiono 12 nuovi annunci.'), []);
  // La data inventata e' rifiutata in ogni forma e lingua, con o senza anno, intera o abbreviata.
  const rejected = [
    ['Dal 12 dicembre 12 nuovi annunci.', 'it', '12 dicembre'],
    ['Il 12 dicembre compaiono 12 annunci.', 'it', '12 dicembre'],
    ['Dal 12 dic. compaiono annunci.', 'it', '12 dic.'],
    ['Dal 4 al 12 dicembre compaiono annunci.', 'it', '4 al 12 dicembre'],
    ['Il 12 dicembre 2026.', 'it', '12 dicembre 2026'],
    ['Il 12.12.2026 compaiono annunci.', 'it', '12.12.2026'],
    ['Il 2026-12-12 compaiono annunci.', 'it', '2026-12-12'],
    ['Am 12. Dezember neue Stellen.', 'de', '12. Dezember'],
    ['Seit 12. Dez. neue Stellen.', 'de', '12. Dez.'],
    ['Bis zum 12.12. neue Stellen.', 'de', '12.12.'],
    ['On December 12 new jobs appear.', 'en', 'December 12'],
    ['On Dec. 12th new jobs appear.', 'en', 'Dec. 12th'],
    ['On 12 December new jobs appear.', 'en', '12 December'],
    ['On 12/12/2026 new jobs appear.', 'en', '12/12/2026'],
    ['Le 12 décembre de nouvelles offres.', 'fr', '12 décembre'],
    ['Depuis le 12 déc. de nouvelles offres.', 'fr', '12 déc.'],
    ['Le 1er décembre et le 12 décembre.', 'fr', '1er décembre'],
  ];
  for (const [text, locale, literal] of rejected) {
    const found = dateViolations(source, text, locale);
    assert.ok(found.length === 1 && found[0].includes(literal.split(' ')[0]), `${text} -> ${JSON.stringify(found)}`);
    // Le cifre della data non arrivano all'estrattore dei numeri: nemmeno come «12» che sarebbe un conteggio del dato.
    assert.deepEqual(numberViolations(source, text, locale).filter((d) => /: 12(?:,|$)/.test(d)), [], text);
  }
  // Il conteggio e le date del dato restano ammessi.
  for (const [text, locale] of [['Sono 12 nuovi annunci.', 'it'], ['Il 5 dicembre 2026 alle 12:00.', 'it'], ['On December 5.', 'en'], ['Am 5. Dezember.', 'de'], ['Le 5 déc.', 'fr'], ['Dal 5 al 5 dicembre.', 'it']]) {
    assert.deepEqual([numberViolations(source, text, locale), dateViolations(source, text, locale)], [[], []], text);
  }
  // Un intervallo con un estremo inventato e' rifiutato anche se l'altro e' nel dato.
  assert.equal(dateViolations(source, 'Dal 4 al 5 dicembre.').length, 1);
});

test('date: «12 dicembre» presente nel dato passa, e «12 nuovi annunci» passa con 12 annunci', () => {
  const noon12 = Date.parse('2026-12-12T12:00:00Z');
  const source = sourceAt(noon12, 12);
  assert.match(source, /letto il 2026-12-12 12:00/);
  for (const [text, locale] of [['Il 12 dicembre compaiono 12 nuovi annunci.', 'it'], ['Dal 12 dic. 12 nuovi annunci.', 'it'], ['On December 12.', 'en'], ['Am 12. Dezember.', 'de'], ['Le 12 décembre.', 'fr'], ['Il 12.12.2026.', 'it'], ['Il 12.12.', 'it']]) {
    assert.deepEqual([numberViolations(source, text, locale), dateViolations(source, text, locale)], [[], []], text);
  }
  // Ma «13 dicembre» no, e con un anno diverso da quello del dato nemmeno «12 dicembre 2025».
  assert.equal(dateViolations(source, 'Il 13 dicembre.').length, 1);
  assert.equal(dateViolations(source, 'Il 12 dicembre 2025.').length, 1);
});

test('date: un solo tokenizzatore, prima dei numeri: le cifre di una data non sono mai conteggi e un non-data resta un numero', () => {
  const source = sourceAt(NOW, 12);
  const facts = jobsFormatFacts(source);
  // Senza date, «12» e' il conteggio e passa; dentro «12 dicembre» e' una data inventata e non e' un numero.
  assert.deepEqual(numbersNotInFacts('Sono 12 annunci.', 'it', facts), []);
  assert.deepEqual(numbersNotInFacts('Dal 12 dicembre, nuovi.', 'it', facts), []);
  assert.deepEqual(datesNotInFacts('Dal 12 dicembre, nuovi.', 'it', facts), ['12 dicembre']);
  // Un mese per esteso senza giorno o un conteggio seguito da una parola qualunque non sono date.
  assert.deepEqual(datesNotInFacts('Sono 12 annunci a dicembre, 12 nuovi di marzo.', 'it', facts), []);
  // «dicembre 2026» non e' un giorno: l'anno non si legge come giorno del mese.
  assert.deepEqual(datesNotInFacts('Nel dicembre 2026 ci sono 12 annunci.', 'it', facts), []);
});

test('freschezza: manifest fresco = ok, piu\' vecchio del limite = saltato (stale-data), senza data o illeggibile = saltato (freshness-missing)', async () => {
  const hours = (h) => new Date(NOW - h * HOUR).toISOString();
  const pickWith = (extra) => pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: fetchOf(freshJobs(14), extra) });
  assert.equal(JOBS_FORMAT_MAX_DATA_AGE_MS, 20 * HOUR);
  assert.equal((await pickWith({ generatedAt: hours(3) })).ok, true);
  assert.equal((await pickWith({ generatedAt: hours(19.9) })).ok, true, 'appena sotto il limite');
  const stale = await pickWith({ generatedAt: hours(20.5) });
  assert.deepEqual([stale.ok, stale.reason, stale.cause], [false, 'shard-unavailable', 'stale-data']);
  assert.equal(stale.detail.cause, 'stale-data');
  assert.equal(stale.detail.maxAgeHours, 20);
  for (const generatedAt of [null, undefined, '', 'ieri', 12345]) {
    const missing = await pickWith({ generatedAt });
    assert.deepEqual([missing.ok, missing.reason, missing.cause], [false, 'shard-unavailable', 'freshness-missing'], String(generatedAt));
  }
  // Nel futuro: entro la tolleranza (5 minuti) passa, oltre e' saltato.
  assert.equal((await pickWith({ generatedAt: new Date(NOW + 4 * 60_000).toISOString() })).ok, true);
  const future = await pickWith({ generatedAt: new Date(NOW + 10 * 60_000).toISOString() });
  assert.deepEqual([future.ok, future.reason, future.cause, future.detail.problem], [false, 'shard-unavailable', 'freshness-missing', 'future']);
  // La data dello shard, se c'e', vale quanto quella del manifest.
  const shardStale = await pickWith({ generatedAt: hours(2), shardGeneratedAt: hours(30) });
  assert.deepEqual([shardStale.reason, shardStale.cause], ['shard-unavailable', 'stale-data']);
  assert.equal((await pickWith({ generatedAt: hours(2), shardGeneratedAt: hours(1) })).ok, true);
});

test('freschezza: integrita\' e freschezza sono UNA funzione, applicata a qualunque cosa restituisca fetchShard', async () => {
  // Il conteggio dichiarato diverso o assente e' la stessa porta: non e' integro, quindi non entra.
  const mismatch = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: fetchOf(freshJobs(14), { expected: 15 }) });
  assert.deepEqual([mismatch.ok, mismatch.reason], [false, 'shard-incomplete']);
  const noCount = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: fetchOf(freshJobs(14), { expected: undefined }) });
  assert.deepEqual([noCount.ok, noCount.reason], [false, 'shard-incomplete']);
  assert.throws(() => assertTrustedShard({ jobs: 'no', expected: 1, generatedAt: FRESH_GENERATED_AT }, { now: NOW }), /senza un elenco/);
  assert.equal(assertTrustedShard(trustedShard([]), { now: NOW }).jobs.length, 0);
  // Con il lettore vero: manifest vecchio di un giorno, hash e conteggio giusti, formato saltato con causa stale-data.
  const old = shardServer({ expected: 14, lengths: [14], generatedAt: new Date(NOW - 26 * HOUR).toISOString() });
  const r = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: old.getUrl }) });
  assert.deepEqual([r.ok, r.reason, r.cause], [false, 'shard-unavailable', 'stale-data']);
  const none = shardServer({ expected: 14, lengths: [14], generatedAt: null });
  const r2 = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: none.getUrl }) });
  assert.deepEqual([r2.reason, r2.cause], ['shard-unavailable', 'freshness-missing']);
  const fresh = shardServer({ expected: 14, lengths: [14] });
  assert.equal((await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: fresh.getUrl }) })).ok, true);
  // Il motivo e' nel log del run: create-article stampa reason e detail (con la causa).
  assert.match(CREATE_ARTICLE, /CANTON_JOBS_FORMAT_SKIPPED section=\$\{SECTION_NAME\} reason=\$\{jobsPick\.reason\}\$\{detail\}/);
});

test('budget: alla scadenza la richiesta in volo e\' ANNULLATA (AbortController), non solo abbandonata', async () => {
  const signals = [];
  const hang = (url, opts) => new Promise((_, reject) => {
    signals.push(opts.signal);
    opts.signal.addEventListener('abort', () => reject(new Error('annullata')), { once: true });
  });
  const r = await pickJobsFormat({
    section: 'canton-be', now: NOW,
    fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: hang, budgetMs: 40 }),
  });
  assert.deepEqual([r.reason, r.cause], ['shard-unavailable', 'budget']);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true, 'nessuna richiesta residua dopo il salto');
  // Con il getUrl vero la richiesta annullata non ritenta: un solo fetch.
  let fetches = 0;
  const { getRewireUrl } = await import('../scripts/lib/rewire-fetch.mjs');
  const real = (url, opts) => getRewireUrl(url, { ...opts, retries: 4, fetchImpl: () => { fetches += 1; return new Promise(() => {}); } });
  const r2 = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard: (key) => fetchCantonJobsShard(key, { getUrl: real, budgetMs: 40 }) });
  assert.equal(r2.cause, 'budget');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(fetches, 1);
});

test('budget residuo: con meno del budget del formato si salta PRIMA del fetch, con abbastanza si legge', async () => {
  let fetched = 0;
  const fetchShard = async () => { fetched += 1; return trustedShard(freshJobs(14)); };
  const short = await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard, remainingMs: JOBS_FORMAT_TOTAL_BUDGET_MS - 1 });
  assert.deepEqual([short.ok, short.reason], [false, 'wall-budget']);
  assert.deepEqual(short.detail, { remainingMs: JOBS_FORMAT_TOTAL_BUDGET_MS - 1, requiredMs: JOBS_FORMAT_TOTAL_BUDGET_MS });
  assert.equal(fetched, 0, 'nessun GET');
  assert.equal((await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard, remainingMs: 0 })).reason, 'wall-budget');
  assert.equal((await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard, remainingMs: JOBS_FORMAT_TOTAL_BUDGET_MS })).ok, true);
  assert.equal(fetched, 1);
  // Senza `remainingMs` (test e chiamanti che non lo conoscono) nessun limite.
  assert.equal((await pickJobsFormat({ section: 'canton-be', now: NOW, fetchShard })).ok, true);
  // create-article passa il residuo vero della scadenza dei nuovi tentativi.
  const block = CREATE_ARTICLE.slice(CREATE_ARTICLE.indexOf('const jobsGate = shouldRunJobsFormat({'), CREATE_ARTICLE.indexOf('// ── Phase 2: Evergreen fallback'));
  assert.match(block, /remainingMs: RUN_DEADLINE\.remainingNewAttemptMs\(\)/);
});

// ── PD-1g: i conteggi sono TIPIZZATI, una cifra si confronta con la misura che l'articolo nomina ──

/** 12 nuovi diretti (6 a Bern, 6 a Thun: Bern domina), 8 in elenco (tetto di 4 per comune), 5 nuovi di agenzia. */
const measuredSource = () => {
  const direct = Array.from({ length: 12 }, (_, i) => job({ title: `Posizione ${'abcdefghijkl'[i]} reparto ${'mnopqrstuvwx'[i]}`, company: `Misura ${i}`, comune: i % 2 ? 'Thun' : 'Bern', hoursAgo: 2 + i * 0.5 }));
  const agency = Array.from({ length: 5 }, (_, i) => job({ title: `Interinale ${'abcde'[i]} turno ${'fghil'[i]}`, company: `Adecco Sezione ${i}`, comune: 'Bern', hoursAgo: 3 + i }));
  return buildJobsFormatSourceContent(digestOf([...direct, ...agency]));
};
const okCount = (source, text, locale = 'it') => numberViolations(source, text, locale).length === 0;

test('conteggi tipizzati: 12 nuovi e 8 in elenco, ogni cifra sta solo nella sua misura (it)', () => {
  const source = measuredSource();
  const facts = jobsFormatFacts(source);
  assert.deepEqual([...facts.typed.direct], ['12']);
  assert.deepEqual([...facts.typed.shown], ['8']);
  assert.deepEqual([...facts.typed.agency], ['5']);
  assert.deepEqual([...facts.typed.byName.get('bern').values], ['6']);
  assert.ok(facts.counts.has('8') && facts.counts.has('12'), 'l\'unione resta: serve solo a sapere che e\' un conteggio');
  assert.equal(okCount(source, 'Compaiono 12 nuovi annunci.'), true);
  assert.equal(okCount(source, 'Compaiono 8 nuovi annunci.'), false, '8 e\' un conteggio del dato ma e\' quello dell\'elenco');
  assert.equal(okCount(source, 'Ne mostriamo 8 annunci in elenco.'), true);
  assert.equal(okCount(source, 'Ne mostriamo 12 annunci in elenco.'), false);
  assert.equal(okCount(source, 'Gli annunci nell\'elenco sono 8.'), true);
  assert.equal(okCount(source, 'Gli annunci nell\'elenco sono 12.'), false);
  assert.equal(okCount(source, 'Su 12 nuovi annunci ne mostriamo 8.'), true, 'ogni cifra legge il proprio sintagma');
  assert.equal(okCount(source, 'Su 8 nuovi annunci ne mostriamo 12.'), false);
  assert.equal(okCount(source, 'Sono 12 gli annunci nuovi, 8 gli annunci mostrati.'), true);
  assert.deepEqual(numberViolations(source, 'Annunci nuovi: 8. Annunci in elenco: 12.'), ['it.body1: 8, 12']);
  // Il totale diretti + agenzie (17) non e' un fatto del dato.
  assert.equal(okCount(source, 'Compaiono 17 nuovi annunci.'), false);
});

test('conteggi tipizzati: stessa regola in inglese, tedesco e francese', () => {
  const source = measuredSource();
  const cases = [
    ['en', '12 new jobs.', true], ['en', '8 new jobs.', false], ['en', '8 jobs shown.', true], ['en', '12 jobs listed.', false], ['en', '8 jobs in the list.', true],
    ['de', '12 neue Stellen.', true], ['de', '8 neue Stellen.', false], ['de', '8 angezeigte Stellen.', true], ['de', '12 angezeigte Stellen.', false], ['de', '8 Stellen in der Liste.', true],
    ['fr', '12 nouvelles offres.', true], ['fr', '8 nouvelles offres.', false], ['fr', '8 offres affichées.', true], ['fr', '12 offres affichées.', false], ['fr', '8 offres dans la liste.', true],
  ];
  for (const [locale, text, expected] of cases) assert.equal(okCount(source, text, locale), expected, `${locale}: ${text}`);
});

test('conteggi tipizzati: agenzie e datori diretti sono misure distinte', () => {
  const source = measuredSource();
  const cases = [
    ['it', '5 annunci di agenzie di collocamento.', true], ['it', '12 annunci di agenzie.', false], ['it', '12 annunci di datori diretti.', true], ['it', '5 annunci di datori diretti.', false],
    ['it', '5 nuovi annunci.', false], ['it', '12 annunci in elenco di agenzie.', false],
    ['en', '5 agency jobs.', true], ['en', '12 agency jobs.', false], ['en', '12 direct jobs.', true], ['en', '5 direct jobs.', false],
    ['de', '5 Stellen von Agenturen.', true], ['de', '12 Stellen von Agenturen.', false], ['de', '12 direkte Stellen.', true], ['de', '5 direkte Stellen.', false],
    ['fr', '5 offres d\'agences.', true], ['fr', '12 offres d\'agences.', false], ['fr', '12 offres directes.', true], ['fr', '5 offres directes.', false],
  ];
  for (const [locale, text, expected] of cases) assert.equal(okCount(source, text, locale), expected, `${locale}: ${text}`);
});

test('conteggi tipizzati: un comune col suo conteggio, non con quello di un altro comune o di un altra misura', () => {
  // 20 nuovi, nessun comune domina (Bern 4 = 20%): topComuni Bern (4), Biel/Bienne (3), Thun (3).
  const comuni = [['Bern', 4], ['Thun', 3], ['Biel/Bienne', 3], ['Langenthal', 2], ['Olten', 2], ['Aarau', 2], ['Zug', 2], ['Chur', 2]];
  const jobs = comuni.flatMap(([comune, n]) => Array.from({ length: n }, (_, i) => job({ title: `Ruolo ${comune} ${'abcd'[i]} gruppo ${i}`, company: `Azienda ${comune} ${i}`, comune, hoursAgo: 2 + i * 0.3 })));
  const source = buildJobsFormatSourceContent(digestOf(jobs));
  assert.match(source, /Nessun comune domina: i piu' presenti sono Bern \(4\), Biel\/Bienne \(3\), Thun \(3\)\./);
  const cases = [
    ['it', '4 annunci a Bern.', true], ['it', '4 annunci a Thun.', false], ['it', '3 annunci a Thun.', true], ['it', '3 annunci a Bern.', false],
    ['it', 'Bern: 4.', true], ['it', 'Bern: 3.', false], ['it', 'Thun (3) e Bern (4).', true], ['it', 'Thun (4) e Bern (3).', false],
    ['it', 'A Biel/Bienne 3 annunci.', true], ['it', 'A Biel/Bienne 4 annunci.', false],
    ['it', '20 nuovi annunci a Thun.', false], ['it', '3 nuovi annunci a Thun.', true],
    ['it', '20 nuovi annunci nel cantone di Bern.', true], ['it', '20 nuovi annunci, di cui 4 a Bern e 3 a Thun.', true],
    ['en', '4 jobs in Bern.', true], ['en', '4 jobs in Thun.', false], ['de', '3 Stellen in Thun.', true], ['de', '4 Stellen in Thun.', false],
    ['fr', '3 offres à Thun.', true], ['fr', '4 offres à Thun.', false],
    // Il comune nomina la misura: 15 sono gli annunci in elenco, non quelli di Bern.
    ['it', '15 annunci a Bern.', false],
    ['it', '15 annunci in elenco.', true],
  ];
  for (const [locale, text, expected] of cases) assert.equal(okCount(source, text, locale), expected, `${locale}: ${text}`);
  // Senza una misura riconoscibile: ammessa solo se il valore sta in UNA sola misura (4 e' solo di Bern, 3 e' di due comuni).
  assert.equal(okCount(source, 'Ci sono 4 annunci.'), true);
  assert.equal(okCount(source, 'Ci sono 3 annunci.'), false, '3 e\' sia Thun sia Biel/Bienne: ambigua');
  assert.equal(okCount(source, 'Ci sono 15 annunci.'), true, 'solo l\'elenco');
  assert.equal(okCount(source, 'Ci sono 7 annunci.'), false, 'non e\' un conteggio del dato');
});

test('conteggi tipizzati: senza misura, due totali uguali (nuovi e in elenco) contano come una misura sola', () => {
  const source = plainSource(); // 3 nuovi, 3 in elenco, Bern (3)
  const facts = jobsFormatFacts(source);
  assert.deepEqual([[...facts.typed.direct], [...facts.typed.shown]], [['3'], ['3']]);
  assert.equal(okCount(source, 'Compaiono 3 nuovi annunci.'), true);
  assert.equal(okCount(source, 'Ne mostriamo 3 in elenco.'), true);
});

// ── PD-1h: la scala di un importo in entrambe le posizioni, i numerali in lettere ──

/** 100 nuovi annunci: 100 e' tra i conteggi della fonte, quindi un importo «100k» non puo' passare per un conteggio. */
const hundredSource = () => buildJobsFormatSourceContent(digestOf(Array.from({ length: 100 }, (_, i) => job({
  title: `Ruolo ${i} gruppo ${i * 7 + 1}`, company: `Societa ${i}`, comune: ['Bern', 'Thun', 'Biel/Bienne', 'Köniz'][i % 4], hoursAgo: 2 + i * 0.1,
}))));

test('importi: la scala (k, Mio., Mrd., million...) vale prima e dopo la valuta, con o senza spazio, con 100 tra i conteggi', () => {
  const source = hundredSource();
  assert.ok(jobsFormatFacts(source).counts.has('100'));
  for (const amount of ['CHF 100k', 'CHF 100 k', 'CHF100k', '€ 1,5 Mio.', 'USD 2 million', '100k CHF', '100kCHF', '100 k CHF', '100 Mio. CHF', '100 Mio CHF',
    'EUR 100K', 'CHF 2 Mrd.', 'CHF 1.5M', '2 M€', '5 mila franchi', '2 milioni di franchi', 'Fr. 100k', 'USD 3 billion', 'CHF 3 milliers', '100 tausend Franken',
    '100k €', 'SEK 100 k']) {
    assert.notEqual(moneyAmount(amount), null, amount);
    const full = verifyJobsFormatArticle({ content: { it: { body1: `Stipendio ${amount}.\n\n${jobListOf(source)}` } } }, source);
    assert.ok(full.violations.some((v) => v.code === 'currency-amount'), amount);
  }
  assert.equal(okCount(source, '100 nuovi annunci.'), true);
  for (const text of ['Ci sono 100 k', 'Disegnatore CAD', 'ALL 100 annunci'.replace('ALL ', ''), '100 m di strada']) assert.equal(moneyAmount(text), null, text);
});

const SPELLED = {
  it: ['dodici nuovi annunci', 'ventuno nuovi annunci', 'cinque nuovi annunci'],
  en: ['twelve new jobs', 'twenty-one new jobs', 'five new jobs'],
  de: ['zwölf neue Stellen', 'einundzwanzig neue Stellen', 'fünf neue Stellen'],
  fr: ['douze nouvelles offres', 'vingt et un nouvelles offres', 'cinq nouvelles offres'],
};

test('numerali in lettere: «twelve new jobs» e un conteggio come «12 new jobs», nelle quattro lingue', () => {
  const source = measuredSource(); // 12 nuovi, 8 in elenco, 5 di agenzia
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const [twelve, twentyOne, five] = SPELLED[locale];
    assert.deepEqual(numberViolations(source, `${twelve}.`, locale), [], `${locale}: ${twelve} con 12 nuovi e' ok`);
    assert.ok(numberViolations(source, `${twentyOne}.`, locale).length > 0, `${locale}: ${twentyOne} non e' nel dato`);
    // 5 e' il totale di agenzia: «cinque nuovi» e' una misura sbagliata, come «5 nuovi».
    assert.ok(numberViolations(source, `${five}.`, locale).length > 0, `${locale}: ${five}`);
  }
  // Con 8 nuovi nel dato, «twelve» non e' piu' vero.
  const eight = buildJobsFormatSourceContent(digestOf(Array.from({ length: 8 }, (_, i) => job({ title: `Posizione ${'abcdefgh'[i]} reparto ${'mnopqrst'[i]}`, company: `Misura ${i}`, comune: i % 2 ? 'Thun' : 'Bern', hoursAgo: 2 + i * 0.5 }))));
  for (const locale of ['it', 'en', 'de', 'fr']) {
    assert.ok(numberViolations(eight, `${SPELLED[locale][0]}.`, locale).length > 0, `${locale}: dodici con 8 nuovi e' rifiutato`);
  }
  // La misura vale anche in lettere: 8 sono in elenco, non nuovi.
  assert.equal(okCount(source, 'Otto annunci in elenco.'), true);
  assert.equal(okCount(source, 'Otto nuovi annunci.'), false);
  assert.equal(okCount(source, 'Zero nuovi annunci.'), false);
});

test('numerali in lettere: composti, centinaia, migliaia e le parole che non sono numeri', () => {
  const cases = [
    ['two hundred and five jobs', ' 205 '], ['duecento annunci', ' 200 '], ['duemilacinquecento annunci', ' 2500 '], ['tremila annunci', ' 3000 '],
    ['dreihundertfünfundzwanzig Stellen', ' 325 '], ['zweitausend Stellen', ' 2000 '], ['quatre-vingt-dix offres', ' 90 '], ['soixante et onze offres', ' 71 '],
    ['deux cents offres', ' 200 '], ['deux mille offres', ' 2000 '], ['zero jobs', ' 0 '],
  ];
  for (const [text, digits] of cases) assert.ok(spellNumerals(text).includes(digits), `${text} -> ${spellNumerals(text)}`);
  // Articoli indeterminativi e parole comuni: invariati.
  for (const text of ['one new job', 'un annuncio', 'una offerta', 'ein Job', 'une offre', 'tu sei qui', 'il 12 per cento', 'cent pour cent', 'centro treno Achtung', 'mila']) {
    assert.equal(spellNumerals(text), text, text);
  }
  assert.ok(spellNumerals('sei nuovi annunci').includes(' 6 '));
  assert.ok(spellNumerals('neuf offres').includes(' 9 '));
  // Il testo della fonte non si riscrive: un titolo con un numerale in lettere non e' prosa dell'articolo.
  assert.equal(spellNumerals('Fachmann zwei Jahre Erfahrung', ['Fachmann zwei Jahre Erfahrung']), 'Fachmann zwei Jahre Erfahrung');
  const source = buildJobsFormatSourceContent(digestOf([job({ title: 'Cuoco dodici stelle', company: 'Cinque Torri SA', comune: 'Bern', hoursAgo: 2 })]));
  assert.equal(okCount(source, 'Cuoco dodici stelle presso Cinque Torri SA.'), true);
});

test('numerali in lettere: anche le durate e le date usano le regole di sempre', () => {
  const source = measuredSource();
  assert.deepEqual(numberViolations(source, 'Pubblicati nelle ultime due settimane.'), numberViolations(source, 'Pubblicati nelle ultime 2 settimane.'));
  assert.equal(dateViolations(source, 'Il dodici dicembre.').length, dateViolations(source, 'Il 12 dicembre.').length);
  assert.equal(dateViolations(source, 'Il dodici dicembre.').length, 1, 'una data che non e\' nel dato resta rifiutata anche in lettere');
});

// ── PD-1i: l'identita' di un annuncio e' fonte + id; datore, titolo e comune servono solo senza id ──

test('identita\' dell\'annuncio: id diversi non si fondono mai, lo stesso id si', () => {
  const base = { title: 'Magazziniere', company: 'Logistica Alfa SA', comune: 'Thun', hoursAgo: 3 };
  const withoutId = (raw) => { const { id, ...rest } = raw; void id; return rest; };
  const others = freshJobs(4);
  const count = (extra) => digestOf([...others, ...extra]).newCount;
  const a = job(base);
  const b = job(base);
  assert.notEqual(a.id, b.id);
  assert.equal(count([a, b]), others.length + 2, 'due annunci con id diversi e stessi tre campi sono due');
  assert.equal(count([a, { ...a }]), others.length + 1, 'lo stesso id due volte e\' uno');
  assert.equal(count([withoutId(a), withoutId(b)]), others.length, 'senza id e con gli stessi tre campi si fondono (e senza id non entrano nell\'elenco)');
  const agencyA = job({ ...base, company: 'Opus Personal AG' });
  const agencyB = job({ ...base, company: 'Opus Personal AG' });
  assert.equal(digestOf([...others, agencyA, agencyB]).agencyNewCount, 2);
  assert.equal(digestOf([...others, agencyA, { ...agencyA }]).agencyNewCount, 1);
  assert.equal(digestOf([...others, withoutId(agencyA), withoutId(agencyB)]).agencyNewCount, 1);
  // Id presente su uno solo: non si fondono (l'assenza dell'id non prova che sia lo stesso annuncio).
  assert.equal(digestOf([...others, agencyA, withoutId(agencyB)]).agencyNewCount, 2);
  // Stesso id ma fonte diversa: due annunci.
  assert.equal(digestOf([...others, { ...agencyA, source: 'a' }, { ...agencyA, source: 'b' }]).agencyNewCount, 2);
  assert.equal(digestOf([...others, { ...agencyA, source: 'a' }, { ...agencyA, source: 'A ' }]).agencyNewCount, 1);
});

test('identita\' dell\'annuncio: i due annunci distinti arrivano a elenco, link e trend', () => {
  const base = { title: 'Infermiere diplomato', company: 'Ospedale Beta', comune: 'Thun' };
  const twins = [job({ ...base, hoursAgo: 2 }), job({ ...base, hoursAgo: 3 })];
  const others = freshJobs(6);
  const digest = digestOf([...others, ...twins]);
  assert.equal(digest.newCount, 8);
  assert.equal(digest.listed.filter((j) => j.title === base.title).length, 2, 'entrambi sono nell\'elenco, con link propri');
  assert.equal(new Set(digest.listed.map((j) => j.slug)).size, digest.listed.length);
  assert.equal(digest.topEmployer?.name, 'Ospedale Beta');
  assert.equal(digest.topEmployer?.count, 2);
});

// ── JOBS140: soglia dei link con 15 offerte, simboli ₹ e ₽ ──

test('link: con 9-15 offerte in elenco ogni annuncio dell\'elenco va linkato (la soglia non si ferma a 8)', async () => {
  for (const n of [9, 12, 15]) {
    const r = await pick(freshJobs(n + 6));
    const jobLines = jobListOf(r.sourceContent).split('\n');
    const total = (r.sourceContent.match(/\| Link: \//g) || []).length;
    assert.ok(total >= 9, `elenco di ${total}`);
    const ok = articleFrom(r.sourceContent);
    assert.equal(verifyJobsFormatArticle(ok, r.sourceContent).ok, true);
    const eight = structuredClone(ok);
    eight.content.it.body1 = `Nuovi annunci.\n\n${jobLines.slice(0, 8).join('\n')}`;
    const v = verifyJobsFormatArticle(eight, r.sourceContent);
    assert.deepEqual(v.violations.map((x) => x.code), ['missing-job-links'], `${total} offerte, 8 link`);
    assert.match(v.violations[0].detail, new RegExp(`8 link agli annunci su ${total} \\(minimo ${total}\\)`));
  }
});

test('link: con meno offerte (8) il minimo resta quello dell\'elenco, senza abbassare il gate', async () => {
  const r = await pick(freshJobs(14));
  const total = (r.sourceContent.match(/\| Link: \//g) || []).length;
  const synthetic = r.sourceContent.split('\n').filter((l, i, a) => !/\| Link: /.test(l) || a.slice(0, i).filter((x) => /\| Link: /.test(x)).length < 8).join('\n');
  assert.equal((synthetic.match(/\| Link: \//g) || []).length, 8);
  const list = jobListOf(r.sourceContent).split('\n');
  const six = { content: { it: { body1: `Nuovi.\n\n${list.slice(0, 6).join('\n')}` } } };
  assert.ok(verifyJobsFormatArticle(six, synthetic).violations.some((x) => x.code === 'missing-job-links'));
  assert.ok(total > 8);
});

test('link: ogni annuncio e\' legato al SUO titolo in ogni lingua; URL sparsi in un footer non bastano', async () => {
  const r = await pick(freshJobs(14));
  const rows = [...r.sourceContent.matchAll(/^\d+\. (.*?) \| Datore: (.*?) \| Comune: (.*?) \| Comparso il: .*? \| Link: (\/\S+)$/gm)];
  const titlesOnly = rows.map(([, title, company, comune]) => `- ${title}, ${company}, ${comune}`).join('\n');
  const footer = rows.map((m) => `[fonte](${m[4]})`).join(' ');
  const wrap = (it, en, de, fr) => ({ content: { it: { title: 'Nuovi annunci', body1: it }, en: { title: 'New jobs', body1: en }, de: { title: 'Neue Stellen', body1: de }, fr: { title: 'Nouveaux emplois', body1: fr } } });
  const list = jobListOf(r.sourceContent);
  assert.equal(verifyJobsFormatArticle(wrap(list, list, list, list), r.sourceContent).ok, true);
  // Titoli presenti, URL solo in un footer / campo separato: rifiutato, in ciascuna lingua.
  const only = (locale) => {
    const a = wrap(list, list, list, list);
    a.content[locale].body1 = titlesOnly;
    a.content[locale].body2 = footer;
    return verifyJobsFormatArticle(a, r.sourceContent);
  };
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const v = only(locale);
    assert.deepEqual(v.violations.map((x) => [x.code, x.detail.split(':')[0]]), [['missing-job-links', locale]], locale);
  }
  // Link con etichetta di un ALTRO annuncio (percorsi scambiati): non lega la coppia.
  const swapped = rows.map(([, , company, comune], i) => `- [${rows[(i + 1) % rows.length][1]}](${rows[i][4]}), ${company}, ${comune}`).join('\n');
  assert.ok(verifyJobsFormatArticle(wrap(swapped, list, list, list), r.sourceContent).violations.some((x) => x.code === 'missing-job-links'));
  // Un'enfasi Markdown nell'etichetta non cambiano l'annuncio.
  const emphasised = rows.map(([, title, company, comune, link]) => `- [**${title}**](${link}), ${company}, ${comune}`).join('\n');
  { const v = verifyJobsFormatArticle(wrap(emphasised, list, list, list), r.sourceContent); assert.equal(v.ok, true, JSON.stringify(v.violations)); }
  const shortTitleSource = r.sourceContent.replace(/^(1\. ).+?( \| Datore:)/m, '$1IT$2');
  const shortTitleList = jobListOf(shortTitleSource);
  const partialLabel = shortTitleList.replace('[IT]', '[Qualità]');
  assert.notEqual(partialLabel, shortTitleList);
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const article = wrap(shortTitleList, shortTitleList, shortTitleList, shortTitleList);
    article.content[locale].body1 = partialLabel;
    const verdict = verifyJobsFormatArticle(article, shortTitleSource);
    assert.deepEqual(verdict.violations.map((x) => [x.code, x.detail.split(':')[0]]), [['missing-job-links', locale]], locale);
  }
});

test('link: titolo, datore, comune e percorso devono stare nella stessa offerta in ogni lingua', async () => {
  const r = await pick(freshJobs(14));
  const listed = r.digest.listed;
  assert.notEqual(listed[0].company, listed[1].company);
  assert.notEqual(listed[0].comune, listed[1].comune);
  const list = jobListOf(r.sourceContent);
  const lines = list.split('\n');
  const locales = ['it', 'en', 'de', 'fr'];
  const original = { content: Object.fromEntries(locales.map((locale) => [locale, { body1: list }])) };
  const { title, path, company, comune } = listed[0];
  const styled = structuredClone(original);
  styled.content.it.body1 = [`- **[${title}](${path})**, **${company}**, *${comune}*`, ...lines.slice(1)]
    .map((row, i) => row.replace(/^- /, `${i + 1}. `)).join('\n');
  const variants = [
    { name: 'datori scambiati', company: true, comune: false },
    { name: 'comuni scambiati', company: false, comune: true },
    { name: 'datori e comuni scambiati', company: true, comune: true },
  ];
  for (const final of [false, true]) {
    assert.deepEqual(verifyJobsFormatArticle(original, r.sourceContent, { final }).violations, []);
    assert.deepEqual(verifyJobsFormatArticle(styled, r.sourceContent, { final }).violations, []);
    for (const locale of locales) {
      for (const variant of variants) {
        const article = structuredClone(original);
        article.content[locale].body1 = lines.map((row, i) => {
          if (i > 1) return row;
          const offer = listed[i];
          const other = listed[1 - i];
          return `- [${offer.title}](${offer.path}), ${variant.company ? other.company : offer.company}, ${variant.comune ? other.comune : offer.comune}`;
        }).join('\n');
        const verdict = verifyJobsFormatArticle(article, r.sourceContent, { final });
        assert.deepEqual(verdict.violations.map((v) => [v.code, v.detail.split(':')[0]]), [['missing-job-links', locale]], variant.name);
      }

      for (const details of [`- ${company}, ${comune}`, `  , ${company}, ${comune}`]) {
        const split = structuredClone(original);
        split.content[locale].body1 = [`- [${title}](${path})`, details, ...lines.slice(1)].join('\n');
        const verdict = verifyJobsFormatArticle(split, r.sourceContent, { final });
        assert.deepEqual(verdict.violations.map((v) => [v.code, v.detail.split(':')[0]]), [['missing-job-links', locale]], 'dati su un’altra riga');
      }
    }
  }
});

test('importi: ₹ e ₽ e gli altri simboli di valuta sono importi, in entrambi gli ordini', () => {
  for (const t of ['₹ 500', '₹500', '500 ₹', '500₹', '₽ 3000', '₽3000', '3000 ₽', '3.000₽', '₩ 900', '₺ 40', '₪ 12', '₴ 50', '₦ 100', '฿ 20', '₱ 20', '₫ 1000', '2 Mio ₹', '100k ₽']) {
    assert.notEqual(moneyAmount(`Paga ${t} al mese`), null, t);
    const v = verifyJobsFormatArticle({ content: { it: { body1: `Stipendio ${t}.` } } }, `${JOBS_FORMAT_MARKER}\n12`);
    assert.ok(v.violations.some((x) => x.code === 'currency-amount'), t);
  }
  for (const t of ['Il simbolo ₹ indica la rupia', 'Il ₽ non e\' un importo', 'rupia ₹', '₽ da solo']) assert.equal(moneyAmount(t), null, t);
});
