/**
 * canton-nonnews.mjs — formati non-news per le sezioni cantonali dietro
 * CANTON_NONNEWS_SECTIONS (F4.2 del piano «cadenza 20 articoli per sezione»).
 * Run with `node --test generator/tests/canton-nonnews.test.mjs`.
 */
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CANTON_NONNEWS_ENV,
  CANTON_NONNEWS_POOL_ID,
  COVERAGE_WINDOW_DAYS,
  MIN_POOL_TOPICS,
  MIN_VERIFIED_FACTS,
  buildNonNewsSourceContent,
  findCrossCantonTemplateClones,
  findTemplateClone,
  decodeHtmlEntities,
  htmlToPlainText,
  parseRetryAfterMs,
  isNonNewsSection,
  parseNonNewsSections,
  pickNonNewsTopic,
  rotationStart,
  sourceCoveredWithin,
  topicSkeleton,
  validateTopicPool,
  verifyTopicOnPage,
  GENERATION_RATE_LIMIT_RETRY,
  withRateLimitRetry,
} from '../scripts/lib/canton-nonnews.mjs';
import { PILOT_SECTIONS, checkOffline, checkOnline, loadAllPools, withRateLimitRetry as verifyWithRateLimitRetry } from '../scripts/verify-canton-evergreen-topics.mjs';
import { buildCantonProfile } from '../scripts/lib/canton-section-profile.mjs';
import { EXPECTED_ABSENT_RC_KEYS, RC_TO_ENV } from '../scripts/load-rc-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const MANIFEST = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci/loop-sync-manifest.json'), 'utf8'));
const POOLS = loadAllPools();
const NOW = Date.parse('2026-11-28T12:00:00Z');
const DAY = 86_400_000;
/** Un `now` per cui la rotazione parte dal primo argomento del pool (ordine deterministico). */
const startAt = (size) => { let at = NOW; while (rotationStart('canton-vs', at, size) !== 0) at += DAY; return at; };

const fact = (evidence) => ({ claim: `claim ${evidence}`, evidence });
const topic = (id, keyword, extra = {}) => ({
  id,
  format: 'guida',
  keyword,
  angle: `angolo ${id}`,
  source: { url: `https://www.vs.ch/web/${id}`, publisher: 'Servizio X', language: 'fr' },
  facts: [fact(`alpha ${id} uno`), fact(`beta ${id} due`), fact(`gamma ${id} tre`)],
  ...extra,
});
const pageFor = (t) => `intro ${t.facts.map((f) => f.evidence).join(' ... ')} fine`;
const pool = (...topics) => ({ schemaVersion: 1, section: 'canton-vs', officialHosts: ['vs.ch'], topics });
const okFetch = (byUrl) => async (url) => (byUrl[url] ? { ok: true, status: 200, text: byUrl[url] } : { ok: false, status: 404, text: '', error: 'HTTP 404' });

// ── La manopola ──────────────────────────────────────────────────────────────

test('manopola: assente o vuota = nessuna sezione, come oggi', () => {
  for (const raw of [undefined, null, '', '  ', ',;']) {
    assert.deepEqual([...parseNonNewsSections(raw).sections], [], JSON.stringify(raw));
    assert.equal(isNonNewsSection('canton-vs', { [CANTON_NONNEWS_ENV]: raw }), false);
  }
  assert.equal(isNonNewsSection('canton-vs', {}), false);
});

test('manopola: stessa sintassi di CANTON_HIGH_CADENCE_SECTIONS (id, codice, all)', () => {
  assert.equal(isNonNewsSection('canton-vs', { [CANTON_NONNEWS_ENV]: 'canton-vs, BE' }), true);
  assert.equal(isNonNewsSection('canton-be', { [CANTON_NONNEWS_ENV]: 'canton-vs, BE' }), true);
  assert.equal(isNonNewsSection('canton-basilea', { [CANTON_NONNEWS_ENV]: 'canton-vs, BE' }), false);
  assert.equal(isNonNewsSection('canton-basilea', { [CANTON_NONNEWS_ENV]: 'all' }), true);
  assert.deepEqual(parseNonNewsSections('canton-xx').unknown, ['canton-xx']);
});

test('Remote Config: la chiave e\' mappata a se stessa e vuoto = assente', () => {
  assert.deepEqual(RC_TO_ENV.CANTON_NONNEWS_SECTIONS, ['CANTON_NONNEWS_SECTIONS']);
  assert.equal(EXPECTED_ABSENT_RC_KEYS.has('CANTON_NONNEWS_SECTIONS'), true);
});

test('profilo: lista vuota = evergreenPool null (exit 4 invariato); in lista = pool non-news', () => {
  assert.equal(buildCantonProfile('canton-vs', {}).evergreenPool, null);
  assert.equal(buildCantonProfile('canton-vs', { cantonNonNews: false }).evergreenPool, null);
  assert.equal(buildCantonProfile('canton-vs', { cantonNonNews: true }).evergreenPool, CANTON_NONNEWS_POOL_ID);
  // I rami discovery e ranker restano spenti: il non-news non li riapre.
  const p = buildCantonProfile('canton-vs', { cantonNonNews: true });
  assert.equal(p.discoveryPool, false);
  assert.equal(p.demandRanker, false);
});

test('create-article: l\'exit 4 resta per pool null, il non-news viene DOPO il pool news', () => {
  const guard = "} else if (!newsSuccess && !candidateSuccess && !SECTION_PROFILE.evergreenPool && cantonEvergreenFallbackTopics().length === 0) {";
  const nonNews = "} else if (!newsSuccess && !candidateSuccess && IS_CANTON && SECTION_PROFILE.evergreenPool === 'canton-nonnews') {";
  const national = "} else if (!newsSuccess && !candidateSuccess) {\n      console.error('📚 Fase 2: Fallback evergreen";
  const iGuard = CREATE_ARTICLE.indexOf(guard);
  const iNonNews = CREATE_ARTICLE.indexOf(nonNews);
  const iNational = CREATE_ARTICLE.indexOf(national);
  assert.ok(iGuard > 0 && iNonNews > iGuard && iNational > iNonNews, 'ordine: exit 4, non-news cantonale, evergreen nazionale');
  assert.match(CREATE_ARTICLE, /CANTON_EVERGREEN_POOL_DISABLED section=/);
  assert.match(CREATE_ARTICLE, /cantonNonNews: isNonNewsSection\(sectionName\)/);
  // Priorita' alle notizie: ogni ramo news che pubblica esce con `return` prima di Fase 2.
  const news = CREATE_ARTICLE.slice(CREATE_ARTICLE.indexOf('await generateAndValidateArticle(url, chosen);'), iGuard);
  assert.match(news, /newsSuccess = true;[\s\S]*return; \/\/ Success/);
  // La guardia anti-template e la copertura a 90 giorni sono cablate nel run.
  const branch = CREATE_ARTICLE.slice(iNonNews, iNational);
  assert.match(branch, /otherCantonArticles: otherCantonRecentArticles/);
  assert.match(branch, /isCovered: \(topic\) => sourceCoveredWithin\(/);
  assert.match(branch, /windowDays: NONNEWS_COVERAGE_WINDOW_DAYS/);
  assert.match(branch, /generateAndValidateArticle\(topic\.source\.url, \{/);
});

// ── Il pool versionato ───────────────────────────────────────────────────────

test('pool pilota: almeno 15 argomenti per canton-basilea, canton-be, canton-vs', () => {
  assert.deepEqual([...PILOT_SECTIONS].sort(), ['canton-basilea', 'canton-be', 'canton-vs']);
  for (const section of PILOT_SECTIONS) {
    assert.ok(POOLS[section], `pool ${section}`);
    assert.ok(POOLS[section].topics.length >= MIN_POOL_TOPICS, `${section}: ${POOLS[section].topics.length} argomenti`);
    assert.deepEqual(validateTopicPool(POOLS[section], { section, minTopics: MIN_POOL_TOPICS }), []);
  }
});

test('pool pilota: ogni argomento ha >= 3 citazioni, fonte https sull\'host ufficiale e formato ammesso', () => {
  for (const [section, p] of Object.entries(POOLS)) {
    for (const t of p.topics) {
      assert.ok(t.facts.length >= MIN_VERIFIED_FACTS, `${section}/${t.id}`);
      assert.ok(t.source.url.startsWith('https://'), `${section}/${t.id}`);
      assert.ok(p.officialHosts.some((h) => new URL(t.source.url).hostname.endsWith(h)), `${section}/${t.id} host`);
    }
    const formats = new Set(p.topics.map((t) => t.format));
    assert.ok(formats.has('guida') && formats.has('dati'), `${section}: guide e dati datati`);
  }
});

test('pool pilota: nessun argomento-clone fra cantoni (stesso scheletro, solo il nome cambiato)', () => {
  assert.deepEqual(findCrossCantonTemplateClones(POOLS), []);
  assert.deepEqual(checkOffline(POOLS).errors, []);
});

test('pool: la validazione rifiuta pool incompleti', () => {
  const bad = pool(topic('a', 'uno due tre'), { ...topic('b', 'quattro cinque sei'), facts: [fact('solo una')] });
  const errors = validateTopicPool(bad, { section: 'canton-vs', minTopics: 3 });
  assert.ok(errors.some((e) => /argomenti 2 < 3/.test(e)));
  assert.ok(errors.some((e) => /1 fatti < 3/.test(e)));
  const offHost = pool({ ...topic('c', 'sette otto nove'), source: { url: 'https://example.com/x', publisher: 'X', language: 'fr' } });
  assert.ok(validateTopicPool(offHost, { section: 'canton-vs' }).some((e) => /fuori da officialHosts/.test(e)));
  assert.ok(validateTopicPool({ ...pool(topic('d', 'a b c')), officialHosts: [] }).some((e) => /officialHosts mancante/.test(e)));
});

// ── Fatti verificati nella fonte ─────────────────────────────────────────────

test('fatti: il confronto e\' verbatim ma tollera apostrofi tipografici, spazi e maiuscole', () => {
  const t = topic('x', 'kw');
  t.facts = [fact('l’aide sociale vise'), fact('Hotline (français)  027'), fact('PASS 13*')];
  const text = htmlToPlainText("<p>L'aide&nbsp;sociale vise</p><script>var x=1</script><b>hotline (français) 027</b> pass 13*");
  assert.equal(verifyTopicOnPage(t, text).ok, true);
  assert.deepEqual(verifyTopicOnPage(t, 'niente').found, []);
});

test('entita\': nomi it/fr/de, numeriche ed esadecimali in un solo passaggio', () => {
  assert.equal(
    htmlToPlainText('<p>&Eacute;t&eacute; &agrave; Gen&egrave;ve, c&oelig;ur, &laquo;Stra&szlig;e&raquo; &ndash; M&uuml;nchen &amp; Z&uuml;rich &mdash; 5&nbsp;&euro; l&rsquo;&eacute;cole &#233; &#xE9; &OElig;</p>'),
    "\u00C9t\u00E9 \u00E0 Gen\u00E8ve, c\u0153ur, \u00ABStra\u00DFe\u00BB \u2013 M\u00FCnchen & Z\u00FCrich \u2014 5 \u20AC l\u2019\u00E9cole \u00E9 \u00E9 \u0152",
  );
  assert.equal(decodeHtmlEntities('&amp;eacute; &amp;amp; &#38;eacute;'), '&eacute; &amp; &eacute;');
  assert.equal(decodeHtmlEntities('&inesistente; &#99999999; &#xD800; &eacute'), '&inesistente; &#99999999; &#xD800; &eacute');
  assert.equal(decodeHtmlEntities('in&shy;formazione'), 'informazione');
  assert.equal(decodeHtmlEntities('&Auml;&auml;&Ouml;&ouml;&Uuml;&uuml;&ccedil;&Ccedil;&icirc;&ocirc;&ecirc;&acirc;&ucirc;&euml;&iuml;'), '\u00C4\u00E4\u00D6\u00F6\u00DC\u00FC\u00E7\u00C7\u00EE\u00F4\u00EA\u00E2\u00FB\u00EB\u00EF');
});

test('fatti: servono almeno 3 citazioni trovate', () => {
  const t = topic('x', 'kw');
  const two = `${t.facts[0].evidence} ${t.facts[1].evidence}`;
  const r = verifyTopicOnPage(t, two);
  assert.equal(r.ok, false);
  assert.equal(r.found.length, 2);
  assert.equal(r.missing.length, 1);
});

// ── La scelta ────────────────────────────────────────────────────────────────

test('senza notizie: sezione in lista -> candidato non-news del pool, con la pagina ufficiale', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const pickedAll = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a), now: NOW,
    fetchPage: okFetch({ [a.source.url]: pageFor(a) }),
  });
  assert.equal(pickedAll.topic.id, 'a');
  assert.equal(pickedAll.verified.length, 3);
  assert.deepEqual(pickedAll.skipped, []);
  const content = buildNonNewsSourceContent(pickedAll.topic, pickedAll.pageText, pickedAll.verified);
  assert.match(content, /FORMATO NON-NEWS CANTONALE/);
  assert.match(content, /Fonte ufficiale: Servizio X — https:\/\/www\.vs\.ch\/web\/a/);
  assert.match(content, /alpha a uno/);
});

test('pool vuoto = nessun candidato (il run dichiara exit 4 come prima)', async () => {
  assert.equal(await pickNonNewsTopic({ section: 'canton-vs', pool: pool(), now: NOW, fetchPage: okFetch({}) }), null);
});

test('copertura a 90 giorni: fonte registrata da meno di 90 giorni esclusa, oltre ammessa', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const key = 'k-a';
  const ledger = (days) => ({ [key]: { articleId: 'x', ts: new Date(NOW - days * DAY).toISOString() } });
  assert.equal(sourceCoveredWithin(ledger(89), key, { now: NOW }), true);
  assert.equal(sourceCoveredWithin(ledger(91), key, { now: NOW }), false);
  assert.equal(sourceCoveredWithin({ [key]: 'storico-senza-data' }, key, { now: NOW }), true);
  assert.equal(sourceCoveredWithin({ [key]: { articleId: 'x', ts: 'rotto' } }, key, { now: NOW }), true);
  assert.equal(sourceCoveredWithin({}, key, { now: NOW }), false);
  assert.equal(COVERAGE_WINDOW_DAYS, 90);
  const run = (days) => pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a), now: NOW,
    isCovered: () => sourceCoveredWithin(ledger(days), key, { now: NOW }),
    fetchPage: okFetch({ [a.source.url]: pageFor(a) }),
  });
  assert.equal(await run(10), null);
  assert.equal((await run(120)).topic.id, 'a');
});

test('argomento coperto negli ultimi 90 giorni: scartato e si passa al successivo', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const b = topic('b', 'imposta successione donazione franchigia');
  const r = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a, b), now: startAt(2),
    isCovered: (t) => t.id === 'a',
    fetchPage: okFetch({ [a.source.url]: pageFor(a), [b.source.url]: pageFor(b) }),
  });
  assert.equal(r.topic.id, 'b');
  assert.deepEqual(r.skipped, [{ id: 'a', reason: 'covered-90d' }]);
});

test('fonte non raggiungibile: argomento escluso', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const b = topic('b', 'imposta successione donazione franchigia');
  const r = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a, b), now: startAt(2),
    fetchPage: okFetch({ [b.source.url]: pageFor(b) }), // a risponde 404
  });
  assert.equal(r.topic.id, 'b');
  assert.deepEqual(r.skipped.map((x) => [x.id, x.reason]), [['a', 'source-unreachable']]);
  const none = await pickNonNewsTopic({ section: 'canton-vs', pool: pool(a), now: NOW, fetchPage: okFetch({}) });
  assert.equal(none, null);
});

test('fatti non verificati nella fonte: argomento escluso (pagina cambiata)', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const stale = `solo ${a.facts[0].evidence} ${a.facts[1].evidence}`;
  const r = await pickNonNewsTopic({ section: 'canton-vs', pool: pool(a), now: NOW, fetchPage: okFetch({ [a.source.url]: stale }) });
  assert.equal(r, null);
  const withSkip = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a, topic('b', 'altro tema diverso')), now: startAt(2),
    fetchPage: okFetch({ [a.source.url]: stale, 'https://www.vs.ch/web/b': pageFor(topic('b', 'x')) }),
  });
  assert.equal(withSkip.topic.id, 'b');
  assert.deepEqual(withSkip.skipped, [{ id: 'a', reason: 'facts-unverified', detail: '2/3' }]);
});

test('ban/strike del ledger evergreen e preflight di duplicato escludono l\'argomento', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const b = topic('b', 'imposta successione donazione franchigia');
  const c = topic('c', 'asilo nido costi contributi famiglie');
  const r = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a, b, c), now: startAt(3),
    isRejected: (t) => t.id === 'a',
    isPreflightDuplicate: (t) => t.id === 'b',
    fetchPage: okFetch({ [a.source.url]: pageFor(a), [b.source.url]: pageFor(b), [c.source.url]: pageFor(c) }),
  });
  assert.equal(r.topic.id, 'c');
  assert.deepEqual(r.skipped.map((x) => x.reason).sort(), ['preflight-duplicate', 'rejected']);
});

test('excludeIds: un argomento gia\' tentato nel run non si riprova', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const r = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a), now: NOW, excludeIds: new Set(['a']),
    fetchPage: okFetch({ [a.source.url]: pageFor(a) }),
  });
  assert.equal(r, null);
});

// ── Anti-template fra cantoni ────────────────────────────────────────────────

test('anti-template: lo scheletro ignora il nome del cantone', () => {
  const vs = topicSkeleton('Imposta alla fonte in Vallese: portale per i conteggi');
  const be = topicSkeleton('Imposta alla fonte nel Canton Berna: portale per i conteggi');
  assert.deepEqual([...vs].sort(), [...be].sort());
  assert.equal(vs.has('vallese'), false);
  assert.equal(be.has('berna'), false);
});

test('anti-template: stesso articolo col solo nome cambiato = clone; argomento specifico = no', async () => {
  const t = topic('vs-fonte', 'Imposta alla fonte in Vallese: portale per i conteggi di dipendenti e frontalieri');
  const clone = findTemplateClone(t, [{ id: 'imposta-alla-fonte-nel-canton-berna-portale-per-i-conteggi-di-dipendenti-e-frontalieri', section: 'canton-be' }]);
  assert.ok(clone && clone.sim >= 0.6);
  assert.equal(findTemplateClone(t, [{ id: 'alluvione-nel-canton-berna-strade-chiuse-oggi', section: 'canton-be' }]), null);
  const r = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(t), now: NOW,
    otherCantonArticles: [{ id: clone.id, section: 'canton-be' }],
    fetchPage: okFetch({ [t.source.url]: pageFor(t) }),
  });
  assert.equal(r, null);
});

test('anti-template: due pool con lo stesso argomento a nome cambiato sono rilevati', () => {
  const vs = { topics: [{ id: 'vs-1', keyword: 'Passaporto e carta d\'identità in Vallese: costi e validità' }] };
  const be = { topics: [{ id: 'be-1', keyword: 'Passaporto e carta d\'identità nel Canton Berna: costi e validità' }] };
  const clones = findCrossCantonTemplateClones({ 'canton-vs': vs, 'canton-be': be });
  assert.equal(clones.length, 1);
  assert.equal(findCrossCantonTemplateClones({ 'canton-vs': vs }).length, 0);
});

// ── Lo script di verifica ────────────────────────────────────────────────────

test('script --check --online: scarta fonti irraggiungibili o con fatti mancanti e non timbra', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const b = topic('b', 'imposta successione donazione franchigia');
  const c = topic('c', 'asilo nido costi contributi famiglie');
  const pools = { 'canton-vs': pool(a, b, c) };
  const { errors, okSections } = await checkOnline(pools, {
    delayMs: 0,
    fetchPage: okFetch({ [a.source.url]: pageFor(a), [b.source.url]: 'pagina senza i fatti' }),
  });
  assert.equal(errors.length, 2);
  assert.match(errors.join('\n'), /canton-vs\/b: solo 0\/3 citazioni/);
  assert.match(errors.join('\n'), /canton-vs\/c: fonte non raggiungibile \(HTTP 404\)/);
  assert.equal(okSections.size, 0);
});

test('429: tentativi limitati con attesa crescente, Retry-After rispettato, pausa per host', async () => {
  const waits = [];
  let clock = 1_000_000;
  const calls = [];
  const seq = [429, 429, 200];
  const fetchPage = async (url) => {
    calls.push(url);
    const status = seq.shift();
    return status === 429 ? { ok: false, status, text: '', error: 'HTTP 429', retryAfterMs: calls.length === 2 ? 60_000 : null } : { ok: true, status, text: 'x' };
  };
  const paced = withRateLimitRetry(fetchPage, {
    delayMs: 100, baseMs: 1000, sleepImpl: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock,
  });
  const r = await paced('https://a.example/1');
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [1000, 60_000]); // base*2^0, poi Retry-After (> base*2^1)
  // stessa host: pausa minima; host diversa: nessuna attesa
  waits.length = 0;
  await paced('https://a.example/2');
  assert.deepEqual(waits, [100]);
  await paced('https://b.example/1');
  assert.deepEqual(waits, [100]);
});

test('429: il wrapper e\' unico, nella libreria, e la generazione lo usa con budget basso', async () => {
  assert.equal(verifyWithRateLimitRetry, withRateLimitRetry);
  assert.ok(GENERATION_RATE_LIMIT_RETRY.attempts <= 3 && GENERATION_RATE_LIMIT_RETRY.maxWaitMs <= 15_000);
  assert.match(CREATE_ARTICLE, /withRateLimitRetry as withNonNewsRateLimitRetry/);
  assert.match(CREATE_ARTICLE, /withNonNewsRateLimitRetry\(\s*\(pageUrl, fetchOpts\) => fetchNonNewsSourcePage\(pageUrl, fetchOpts\),\s*\{\s*\.\.\.NONNEWS_RATE_LIMIT_RETRY/);
  assert.match(CREATE_ARTICLE, /fetchPage: nonNewsPagedFetch,/);
  assert.doesNotMatch(CREATE_ARTICLE, /fetchPage: \(pageUrl\) => fetchNonNewsSourcePage\(pageUrl\)/);
  // percorso di generazione: un 429 transitorio non scarta il candidato
  const a = topic('a', 'guida permessi lavoro stranieri');
  let calls = 0;
  const raw = async () => {
    calls += 1;
    return calls === 1 ? { ok: false, status: 429, text: '', error: 'HTTP 429', retryAfterMs: 1 } : { ok: true, status: 200, text: pageFor(a) };
  };
  const paced = withRateLimitRetry(raw, { ...GENERATION_RATE_LIMIT_RETRY, delayMs: 0, sleepImpl: async () => {} });
  const pick = await pickNonNewsTopic({ section: 'canton-vs', pool: pool(a), now: NOW, fetchPage: paced });
  assert.equal(pick.topic.id, 'a');
  assert.equal(calls, 2);
});

test('429 a budget esaurito: il cooldown di Retry-After dell\'host resta', async () => {
  let clock = 5_000_000;
  const waits = [];
  const fetchPage = async () => ({ ok: false, status: 429, text: '', error: 'HTTP 429', retryAfterMs: 30_000 });
  const paced = withRateLimitRetry(fetchPage, {
    attempts: 2, baseMs: 10, delayMs: 100, maxWaitMs: 120_000,
    sleepImpl: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock,
  });
  const r = await paced('https://a.example/1');
  assert.equal(r.rateLimited, true);
  waits.length = 0;
  await paced('https://a.example/2');
  assert.equal(waits[0], 30_000); // non solo i 100 ms di pausa gentile
});

test('scadenza: nessuna attesa, retry o timeout oltre il tempo residuo; riserva ricontrollata dopo il fetch', async () => {
  let clock = 9_000_000;
  const waits = [];
  const seen = [];
  const sleepImpl = async (ms) => { waits.push(ms); clock += ms; };
  const raw429 = async (url, opts) => { seen.push(opts?.timeoutMs); return { ok: false, status: 429, text: '', error: 'HTTP 429', retryAfterMs: null }; };
  // scadenza a 3 s: l'attesa di 5 s non ci sta, quindi nessun retry
  const near = withRateLimitRetry(raw429, { attempts: 3, baseMs: 5_000, delayMs: 0, sleepImpl, now: () => clock, deadlineMs: () => clock + 3_000 });
  const r = await near('https://a.example/1');
  assert.equal(seen.length, 1);
  assert.equal(seen[0], 3_000); // timeout del fetch accorciato al residuo
  assert.deepEqual(waits, []);
  assert.equal(r.rateLimited, true);
  assert.equal(r.deadlineExceeded, true);
  // scadenza gia' passata: nemmeno il primo fetch
  seen.length = 0;
  const past = withRateLimitRetry(raw429, { sleepImpl, now: () => clock, deadlineMs: clock - 1 });
  const p = await past('https://b.example/1');
  assert.equal(seen.length, 0);
  assert.equal(p.deadlineExceeded, true);
  // senza scadenza il fetch non riceve alcun timeout forzato
  seen.length = 0;
  await withRateLimitRetry(async (u, o) => { seen.push(o); return { ok: true, status: 200, text: 'x' }; })('https://c.example/');
  assert.deepEqual(seen, [undefined]);
  // riserva insufficiente dopo il fetch: candidato non accettato
  const a = topic('a', 'guida permessi lavoro stranieri');
  let left = true;
  const slowFetch = async () => { left = false; return { ok: true, status: 200, text: pageFor(a) }; };
  const pick = await pickNonNewsTopic({ section: 'canton-vs', pool: pool(a), now: NOW, fetchPage: slowFetch, hasTimeLeft: () => left });
  assert.equal(pick.timeExhausted, true);
  assert.equal(pick.topic, null);
  let stopRequested = false;
  let stopClock = 5_000_000;
  let stopFetches = 0;
  let stoppedPage;
  const stopAwareFetch = withRateLimitRetry(async () => {
    stopFetches += 1;
    return { ok: false, status: 429, text: '', error: 'HTTP 429', retryAfterMs: null };
  }, {
    attempts: 3,
    baseMs: 5_000,
    delayMs: 0,
    now: () => stopClock,
    sleepImpl: async (ms) => { stopRequested = true; stopClock += ms; },
    deadlineMs: () => stopRequested ? stopClock : stopClock + 30_000,
  });
  const stoppedPick = await pickNonNewsTopic({
    section: 'canton-vs', pool: pool(a), now: NOW,
    fetchPage: async (url) => { stoppedPage = await stopAwareFetch(url); return stoppedPage; },
    hasTimeLeft: () => !stopRequested,
  });
  assert.equal(stopFetches, 1);
  assert.equal(stoppedPage.deadlineExceeded, true);
  assert.equal(stoppedPick.timeExhausted, true);
  assert.equal(stoppedPick.topic, null);
  assert.match(CREATE_ARTICLE, /hasTimeLeft: \(\) => !_sigtermStopRequested\s+&& RUN_WALL_BUDGET_MS - \(Date\.now\(\) - RUN_START_MS\) >= MIN_VIABLE_ATTEMPT_MS/);
  assert.match(CREATE_ARTICLE, /deadlineMs: \(\) => _sigtermStopRequested\s+\? Date\.now\(\)\s+: RUN_START_MS \+ RUN_WALL_BUDGET_MS - MIN_VIABLE_ATTEMPT_MS/);
  const nonNewsSelection = CREATE_ARTICLE.slice(
    CREATE_ARTICLE.indexOf('const pick = await pickNonNewsTopic({'),
    CREATE_ARTICLE.indexOf('await generateAndValidateArticle(topic.source.url'),
  );
  assert.match(nonNewsSelection, /if \(_sigtermStopRequested\) \{\s*RUN_REPORT\.notes\.push\('Canton non-news loop stopped after SIGTERM'\);\s*break;\s*\}/);
  assert.match(CREATE_ARTICLE, /if \(pick\?\.timeExhausted\)/);
});

test('429 persistente: non verificabile, non fallito, non timbrato, exit diverso da 0', async () => {
  const a = topic('a', 'guida permessi lavoro stranieri');
  const b = topic('b', 'imposta successione donazione franchigia');
  const pools = { 'canton-vs': pool(a, b) };
  let calls = 0;
  const fetchPage = async (url) => {
    if (url === a.source.url) return { ok: true, status: 200, text: pageFor(a) };
    calls += 1;
    return { ok: false, status: 429, text: '', error: 'HTTP 429', retryAfterMs: 1 };
  };
  const res = await checkOnline(pools, { delayMs: 0, fetchPage, retry: { attempts: 3, baseMs: 1, sleepImpl: async () => {} } });
  assert.equal(calls, 3);
  assert.equal(res.errors.length, 0);
  assert.equal(res.unverifiable.length, 1);
  assert.match(res.unverifiable[0], /canton-vs\/b: non verificabile ora/);
  assert.equal(res.okSections.size, 0);
  assert.deepEqual(res.stats['canton-vs'], { topics: 2, ok: 1, failed: 0, unverifiable: 1 });
  assert.equal(parseRetryAfterMs('7'), 7000);
  assert.equal(parseRetryAfterMs('Wed, 01 Jan 2031 00:00:10 GMT', Date.parse('2031-01-01T00:00:00Z')), 10_000);
  assert.equal(parseRetryAfterMs('boh'), null);
  assert.equal(parseRetryAfterMs(null), null);
});

test('script: uso errato = exit 2; --check offline sui pool reali = exit 0', () => {
  const script = path.join(ROOT, 'generator/scripts/verify-canton-evergreen-topics.mjs');
  assert.equal(spawnSync('node', [script], { encoding: 'utf8' }).status, 2);
  const ok = spawnSync('node', [script, '--check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
});

test('CLI has: exit 0 solo per le sezioni in lista', () => {
  const cli = path.join(ROOT, 'generator/scripts/lib/canton-nonnews.mjs');
  const run = (section, env) => spawnSync('node', [cli, 'has', section], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }).status;
  assert.equal(run('canton-vs', {}), 1);
  assert.equal(run('canton-vs', { [CANTON_NONNEWS_ENV]: 'canton-vs' }), 0);
  assert.equal(run('canton-be', { [CANTON_NONNEWS_ENV]: 'canton-vs' }), 1);
});

// ── Manifest del mirror ──────────────────────────────────────────────────────

test('manifest: i file nuovi del corpus hanno la voce corpus-only', () => {
  const entries = new Map(MANIFEST.files.map((f) => [f.path, f]));
  for (const file of [
    'generator/scripts/lib/canton-nonnews.mjs',
    'generator/scripts/verify-canton-evergreen-topics.mjs',
    'generator/tests/canton-nonnews.test.mjs',
    ...PILOT_SECTIONS.map((s) => `generator/data/canton-evergreen-topics/${s}.json`),
  ]) {
    assert.equal(entries.get(file)?.mode, 'corpus-only', file);
  }
});
