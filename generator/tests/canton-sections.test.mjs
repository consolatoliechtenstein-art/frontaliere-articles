/**
 * canton-sections.test.mjs — contratto del profilo editoriale delle 24 sezioni
 * cantonali (`generator/data/canton-sections.json`) e del suo validatore
 * (`scripts/ci/validate-canton-sections.mjs`). `node --test`, offline.
 *
 * Due famiglie di test:
 *
 *   - il profilo REALE passa il validatore, e i legami che il validatore
 *     legge dal testo di altri file (DEAD_NEWS_DOMAINS e le liste globali in
 *     create-article.mjs, i minuti di cron di generate-article.yml, i gruppi
 *     di canton-url-slugs.json) si leggono davvero: un parser che torna vuoto
 *     renderebbe vacuo il controllo corrispondente;
 *   - ogni regola, rotta apposta su una copia del profilo, produce la sua
 *     violazione. Senza questa meta' un validatore che non controlla niente
 *     passerebbe verde quanto uno che controlla tutto.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAILY_BUDGET_TIERS,
  TI_SHARED_NEWS_FEEDS,
  isAllowedSharedNewsFeed,
  normalizeFeedUrl,
  isWholeSiteBlock,
  NEWS_KINDS,
  PROFILE_REL,
  robotsRuleBlocksCrawler,
  loadContext,
  validateCantonSections,
} from '../../scripts/ci/validate-canton-sections.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROFILE = JSON.parse(fs.readFileSync(path.join(ROOT, PROFILE_REL), 'utf8'));
const CTX = loadContext(ROOT);

const clone = () => structuredClone(PROFILE);
const canton = (doc, code) => doc.cantons.find((c) => c.code === code);
const firstNews = (doc, code) => canton(doc, code).newsSources[0];
function expectViolation(doc, re) {
  const errors = validateCantonSections(doc, CTX);
  assert.ok(errors.some((e) => re.test(e)), `nessuna violazione ${re} fra:\n  ${errors.join('\n  ') || '(nessuna)'}`);
}

// ── Il profilo reale ────────────────────────────────────────────────────────

test('il profilo committato rispetta il contratto', () => {
  const errors = validateCantonSections(PROFILE, CTX);
  assert.deepEqual(errors, [], `violazioni nel profilo:\n  ${errors.join('\n  ')}`);
});

test('copre i 24 gruppi di canton-url-slugs.json, nello stesso ordine', () => {
  assert.deepEqual(PROFILE.cantons.map((c) => c.code), Object.keys(CTX.slugs.cantons));
  assert.equal(PROFILE.cantons.length, 24);
});

test('ogni cantone ha almeno una fonte news (un cantone vuoto non potrebbe mai essere acceso)', () => {
  const empty = PROFILE.cantons.filter((c) => c.newsSources.length === 0).map((c) => c.code);
  assert.deepEqual(empty, []);
});

test('LU non interroga i feed Luzerner Zeitung che hanno restituito 403', () => {
  const lucerna = canton(PROFILE, 'LU');
  const host = 'www.luzernerzeitung.ch';
  const active = lucerna.newsSources.filter((source) => new URL(source.url).hostname === host);
  const rejected = lucerna.rejectedSources.filter((source) => new URL(source.url).hostname === host);
  const lastAvailableCounts = Object.fromEntries(rejected.map((source) => [new URL(source.url).pathname, source.items7d]));

  assert.equal(active.length, 0);
  assert.equal(rejected.length, 5);
  assert.ok(rejected.every((source) => source.reason === 'sourceUnavailable'));
  assert.deepEqual(lastAvailableCounts, {
    '/zentralschweiz/luzern.rss': 55,
    '/zentralschweiz.rss': 35,
    '/thema/luzerner-polizei.rss': 8,
    '/thema/praemienverbilligung.rss': 3,
    '/thema/luzerner-kantonsspital.rss': 3,
  });
  assert.ok(rejected.every((source) => source.verifiedAt === '2026-10-08'));
  assert.ok(rejected.every((source) => /HTTP 403/u.test(source.notes) && /cf-mitigated: challenge/u.test(source.notes)));
  assert.ok(lucerna.newsSources.some((source) => source.url === 'https://www.stadtluzern.ch/aktuelles/news.rss'));
});

test('il feed LZ condiviso resta archiviato per LU, OW e ZG senza aggirare la sfida Cloudflare', () => {
  const sharedUrl = 'https://www.luzernerzeitung.ch/zentralschweiz.rss';

  for (const code of ['LU', 'OW', 'ZG']) {
    const profile = canton(PROFILE, code);
    const active = profile.newsSources.filter((source) => source.url === sharedUrl);
    const rejected = profile.rejectedSources.filter((source) => source.url === sharedUrl);

    assert.equal(active.length, 0, `${code} must not fetch the hosted-403 URL`);
    assert.equal(rejected.length, 1, `${code} must preserve one archived source record`);
    assert.equal(rejected[0].reason, 'sourceUnavailable');
    assert.equal(rejected[0].items7d, 35);
    assert.equal(rejected[0].verifiedAt, '2026-10-08');
    assert.match(rejected[0].notes, /run hosted 46098366937/u);
    assert.match(rejected[0].notes, /dal laptop il 2026-11-28 riceve ugualmente HTTP 403/u);
  }
});

test('le fonti dietro una sfida Cloudflare o un blocco WAF per il nostro UA restano archiviate (nessun aggiramento, D10)', () => {
  const challenged = {
    AG: ['aargauerzeitung.ch'], APPENZELLO: ['tagblatt.ch'], BASILEA: ['bzbasel.ch'], NW: ['nidwaldnerzeitung.ch'],
    OW: ['luzernerzeitung.ch'], SG: ['tagblatt.ch'], SH: ['shpower.ch'], SO: ['solothurnerzeitung.ch', 'oltnertagblatt.ch', 'grenchnertagblatt.ch'],
    TG: ['tagblatt.ch'], UR: ['luzernerzeitung.ch'], ZG: ['zugerzeitung.ch', 'luzernerzeitung.ch'],
  };
  const wafBlocked = { GE: ['www.unige.ch'] };
  const hostOf = (source) => new URL(source.url).hostname.replace(/^www\./u, '');
  for (const [code, hosts] of Object.entries(challenged)) {
    const c = canton(PROFILE, code);
    assert.deepEqual(c.newsSources.filter((s) => hosts.includes(hostOf(s))).map((s) => s.url), [], `${code}: fonte con sfida ancora attiva`);
    const archived = c.rejectedSources.filter((s) => hosts.includes(hostOf(s)) && s.decisionAt === '2026-11-28');
    assert.ok(archived.length >= 1, `${code}: nessuna voce archiviata`);
    for (const source of archived) {
      assert.equal(source.reason, 'sourceUnavailable');
      assert.equal(source.decisionAt, '2026-11-28');
      assert.match(source.notes, /cf-mitigated: challenge/u);
      assert.match(source.notes, /senza retry né aggiramento/u);
    }
  }
  for (const [code, hosts] of Object.entries(wafBlocked)) {
    const c = canton(PROFILE, code);
    assert.deepEqual(c.newsSources.filter((s) => hosts.includes(new URL(s.url).hostname)).map((s) => s.url), []);
    const archived = c.rejectedSources.filter((s) => hosts.includes(new URL(s.url).hostname));
    assert.equal(archived.length, 2);
    for (const source of archived) assert.match(source.notes, /l'UA non si cambia per eludere la regola/u);
  }
  for (const c of PROFILE.cantons) assert.ok(c.newsSources.length >= 5, `${c.code}: troppo poche fonti attive dopo l'archiviazione`);
});

test('le fonti news sono solo di tipo notizia; i dati di categoria non entrano nel generatore (D11)', () => {
  for (const c of PROFILE.cantons) {
    for (const s of c.newsSources) assert.ok(NEWS_KINDS.has(s.kind), `${c.code} ${s.url}: kind ${s.kind}`);
  }
  // Le categorie dati esistono e sono usate: senza almeno una fonte la separazione D11 sarebbe solo nominale.
  const dataCount = PROFILE.cantons.reduce((a, c) => a + Object.values(c.categoryDataSources).flat().length, 0);
  assert.ok(dataCount > 0);
});

// ── I legami letti dal testo di altri file ──────────────────────────────────

test('DEAD_NEWS_DOMAINS si legge dal sorgente di create-article.mjs', () => {
  assert.ok(CTX.deadDomains.length > 0, 'lista vuota: il controllo sui domini morti sarebbe vacuo');
  assert.ok(CTX.deadDomains.includes('santesuisse.ch'));
  assert.ok(CTX.deadDomains.includes('bag.admin.ch'));
});

test('NEWS_SOURCES e NEWS_SOURCES_SVIZZERA si leggono dal sorgente (D6/D12)', () => {
  assert.ok(CTX.globalNewsUrls.size > 20);
  assert.ok(CTX.globalNewsUrls.has('https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml'));
  assert.ok(CTX.globalNewsUrls.has('https://www.rsi.ch/info/economia/?f=rss'), 'voce della lista svizzera');
});

test('i minuti di cron riservati vengono da generate-article.yml (frontaliere :07, svizzera :37)', () => {
  assert.ok(CTX.reservedCronMinutes.has(7));
  assert.ok(CTX.reservedCronMinutes.has(37));
});

test('la tabella D19 copre esattamente i 24 gruppi, una volta sola', () => {
  const all = Object.values(DAILY_BUDGET_TIERS).flat();
  assert.equal(new Set(all).size, all.length, 'un cantone compare in due fasce');
  assert.deepEqual([...all].sort(), Object.keys(CTX.slugs.cantons).sort());
});

test('la policy robots ha host bloccati da far valere su tutti i cantoni', () => {
  // Il controllo cross-cantone deve riconoscere un divieto applicabile al
  // nostro UA o a `*`, non il semplice fatto che un bot AI nominato abbia un
  // Disallow: /.
  assert.equal(isWholeSiteBlock('User-agent: GPTBot -> Disallow: /'), false);
  assert.equal(isWholeSiteBlock('User-agent: * -> Disallow: /'), true);
  const exception = 'User-agent: * -> Disallow: /; User-agent: * -> Allow: /news/';
  assert.equal(isWholeSiteBlock(exception, 'FrontaliereTicinoBot', 'https://example.ch/news/item'), false);
  assert.equal(isWholeSiteBlock(exception, 'FrontaliereTicinoBot', 'https://example.ch/private/item'), true);
  assert.equal(robotsRuleBlocksCrawler('User-agent: GPTBot -> Disallow: /; User-agent: * -> Allow: /', 'https://example.ch/news'), false);
});

test('SHN e Schaffhausen24 sono ammesse quando il blocco robots è solo nominativo', () => {
  const c = canton(PROFILE, 'SH');
  assert.equal(c.rejectedSources.filter((s) => s.reason !== 'sourceUnavailable').length, 1);
  assert.equal(c.ownerDecisionPending.length, 0);
  assert.equal(c.newsSources.filter((s) => s.url.includes('shn.ch/')).length, 7);
  assert.equal(c.newsSources.some((s) => s.url === 'https://www.schaffhausen24.ch/alle-news'), true);
  assert.equal(c.categoryDataSources.eventi.some((s) => s.url === 'https://www.schaffhausen24.ch/agenda'), true);
  for (const source of c.newsSources.filter((s) => s.url.includes('shn.ch/'))) {
    assert.equal(source.quirks.excludePaywalledCards, true);
    assert.equal(source.quirks.paywall, 'title+lead');
  }
  assert.equal(c.ownerDecisionPending.some((p) => /shn\.ch|schaffhausen24\.ch/.test(p.url)), false);
});

// ── Ogni regola, rotta apposta ──────────────────────────────────────────────

test('viola: gruppo mancante', () => {
  const doc = clone();
  doc.cantons = doc.cantons.filter((c) => c.code !== 'UR');
  expectViolation(doc, /gruppi mancanti.*UR/);
});

test('viola: section e members incoerenti con canton-url-slugs.json', () => {
  const doc = clone();
  canton(doc, 'BASILEA').section = 'canton-bs';
  canton(doc, 'APPENZELLO').members = ['AI'];
  expectViolation(doc, /BASILEA: section/);
  expectViolation(doc, /APPENZELLO: members/);
});

test('viola: URL non https', () => {
  const doc = clone();
  firstNews(doc, 'GE').url = firstNews(doc, 'GE').url.replace('https:', 'http:');
  expectViolation(doc, /GE: newsSources: URL non https/);
});

test('viola: URL duplicato dentro il cantone (anche fra news e dati)', () => {
  const doc = clone();
  const c = canton(doc, 'TI');
  c.categoryDataSources.servizi.push({ ...c.newsSources[0] });
  expectViolation(doc, /TI: categoryDataSources\.servizi: URL duplicato/);
});

test('viola: dominio in DEAD_NEWS_DOMAINS', () => {
  const doc = clone();
  canton(doc, 'ZH').newsSources.push({ ...firstNews(doc, 'ZH'), url: 'https://www.santesuisse.ch/it/news' });
  expectViolation(doc, /ZH: newsSources: dominio in DEAD_NEWS_DOMAINS \(santesuisse\.ch\)/);
});

test('viola: fonte gia\' nelle liste globali (D12 per il Ticino)', () => {
  // L'eccezione del 2026-12-05 copre solo i due RSS ticinesi: ogni altra fonte
  // gia' in NEWS_SOURCES resta vietata anche a TI (qui rss_home di tio.ch).
  const doc = clone();
  const url = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_home.xml';
  assert.ok(CTX.globalNewsUrls.has(url), 'presupposto: la fonte e\' in NEWS_SOURCES');
  canton(doc, 'TI').newsSources.push({ ...firstNews(doc, 'TI'), url });
  expectViolation(doc, /TI: newsSources .*rss_home\.xml: gia' in NEWS_SOURCES/);
});

// ── Eccezione D6/D12 per i feed ticinesi (decisione del proprietario, 2026-12-05) ──

test('i due RSS ticinesi sono in NEWS_SOURCES E nel profilo di TI, e il validatore li accetta', () => {
  const urls = TI_SHARED_NEWS_FEEDS.TI;
  assert.deepEqual([...urls], [
    'https://media.laregione.ch/files/domains/laregione.ch/rss/rss_ticino.xml',
    'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml',
  ]);
  const ti = canton(PROFILE, 'TI');
  for (const url of urls) {
    assert.ok(CTX.globalNewsUrls.has(url), `${url}: l'eccezione ha senso solo per un feed davvero in NEWS_SOURCES`);
    const source = ti.newsSources.find((src) => src.url === url);
    assert.ok(source, `${url}: manca fra le newsSources di TI`);
    assert.equal(source.parser, 'rss');
    assert.equal(source.format, 'rss');
    assert.equal(source.kind, 'media');
    assert.equal(source.language, 'it');
  }
  assert.deepEqual(validateCantonSections(PROFILE, CTX), []);
});

test('l\'eccezione vale per il solo cantone TI e per quei soli URL', () => {
  for (const url of TI_SHARED_NEWS_FEEDS.TI) {
    assert.equal(isAllowedSharedNewsFeed('TI', url), true);
    for (const code of Object.keys(CTX.slugs.cantons).filter((c) => c !== 'TI')) {
      assert.equal(isAllowedSharedNewsFeed(code, url), false, `${code} non deve avere l'eccezione`);
    }
  }
  assert.equal(isAllowedSharedNewsFeed('TI', 'https://media.tio.ch/files/domains/tio.ch/rss/rss_home.xml'), false);
  assert.equal(isAllowedSharedNewsFeed('TI', 'https://media.laregione.ch/files/domains/laregione.ch/rss/rss_svizzera.xml'), false);
  assert.deepEqual(Object.keys(TI_SHARED_NEWS_FEEDS), ['TI']);
});

// Revisione PR #106 (10:43Z, giro 4): la normalizzazione di `normalizeFeedUrl` non unisce nulla di reale.
test('nessun feed configurato usa utm_*, e le sole coppie che differiscono per la barra finale sono lo stesso feed', () => {
  const urls = new Set([...CTX.globalNewsUrls]);
  for (const c of PROFILE.cantons) for (const key of ['newsSources', 'ownerDecisionPending', 'rejectedSources']) for (const s of c[key] || []) urls.add(s.url);
  assert.deepEqual([...urls].filter((u) => /[?&]utm_/iu.test(u)), []);
  const byNormalized = new Map();
  for (const u of urls) byNormalized.set(normalizeFeedUrl(u), [...(byNormalized.get(normalizeFeedUrl(u)) || []), u]);
  const merged = [...byNormalized.values()].filter((list) => list.length > 1).map((list) => list.map((u) => new URL(u).host).sort().join(' '));
  // Misurato il 2026-12-06: `/feed` e `/feed/` rispondono con un redirect all'altra forma e lo stesso numero di item.
  assert.deepEqual(merged.sort(), ['grenzgaengerzentrum.de grenzgaengerzentrum.de', 'www.lavoroediritti.com www.lavoroediritti.com']);
});

// Revisione PR #106 (08:57Z, giro 11): il codice viene dal file del profilo, non da una chiave nota.
test('un code ereditato dal prototipo (__proto__, constructor) non lancia: e un errore di schema raccolto', () => {
  const url = [...CTX.globalNewsUrls][0];
  for (const code of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(isAllowedSharedNewsFeed(code, url), false, code);
    const doc = clone();
    const odd = structuredClone(canton(doc, 'ZH'));
    odd.code = code;
    odd.newsSources = [{ ...odd.newsSources[0], url }];
    doc.cantons.push(odd);
    let errors;
    assert.doesNotThrow(() => { errors = validateCantonSections(doc, CTX); }, code);
    assert.ok(errors.some((e) => e.includes(`gruppi non presenti`) && e.includes(code)), `${code}: ${errors.join(' | ')}`);
    assert.ok(errors.some((e) => e.includes('D6/D12')), `${code}: il feed globale resta una violazione`);
  }
});

// Revisione PR #106 (03:24Z): il confronto e' sulla forma normalizzata, da entrambi i lati.
test('isAllowedSharedNewsFeed normalizza schema, host, barra finale e utm_* da entrambi i lati', () => {
  const tio = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml';
  for (const variant of [
    'http://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml',
    'https://MEDIA.Tio.ch/files/domains/tio.ch/rss/rss_ticino.xml',
    'https://media.tio.ch:443/files/domains/tio.ch/rss/rss_ticino.xml',
    `${tio}/`,
    `${tio}?utm_source=x&utm_medium=rss`,
    `${tio}#top`,
    `  ${tio}  `,
  ]) {
    assert.equal(isAllowedSharedNewsFeed('TI', variant), true, variant);
    assert.equal(normalizeFeedUrl(variant), normalizeFeedUrl(tio), variant);
  }
  // Un parametro che non e' utm_* e un altro percorso fanno un altro feed.
  assert.equal(isAllowedSharedNewsFeed('TI', `${tio}?edition=2`), false);
  assert.equal(isAllowedSharedNewsFeed('TI', 'https://media.tio.ch/files/domains/tio.ch/rss/rss_home.xml'), false);
  assert.equal(isAllowedSharedNewsFeed('ZH', `${tio}/`), false);
  assert.equal(normalizeFeedUrl('https://x.test/a?b=2&a=1&utm_x=3'), 'https://x.test/a?a=1&b=2');
  assert.equal(normalizeFeedUrl('not a url'), 'not a url');
  // Parametri ripetuti: si ordina per sola chiave, i valori della stessa chiave conservano l'ordine.
  assert.equal(normalizeFeedUrl('https://x.test/a?id=2&id=1'), 'https://x.test/a?id=2&id=1');
  assert.notEqual(normalizeFeedUrl('https://x.test/a?id=1&id=2'), normalizeFeedUrl('https://x.test/a?id=2&id=1'));
  assert.equal(normalizeFeedUrl('https://x.test/a?z=1&id=2&utm_source=q&id=1&a=0'), 'https://x.test/a?a=0&id=2&id=1&z=1');
  assert.equal(isAllowedSharedNewsFeed('TI', `${tio}?id=2&id=1`), false);
  // L'equivalenza http/https e l'assenza di utm_* valgono per il confronto, non per la richiesta:
  // la normalizzazione e' di sola validazione e il profilo dichiara l'URL che lo scanner richiede.
  assert.equal(normalizeFeedUrl('http://x.test/a?utm_medium=m'), 'https://x.test/a');
  // Il lato dell'allowlist: la normalizzazione vale anche per una voce scritta in forma diversa.
  const original = TI_SHARED_NEWS_FEEDS.TI;
  assert.ok(original.every((url) => normalizeFeedUrl(url) === url), 'le voci dell\'allowlist sono gia\' in forma normalizzata');
  // D6/D12: un feed globale ripetuto con schema o utm diversi non sfugge al divieto in un altro cantone.
  const doc = clone();
  canton(doc, 'ZH').newsSources.push({ ...firstNews(doc, 'ZH'), url: `http://MEDIA.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml/?utm_source=a` });
  expectViolation(doc, /ZH: newsSources .*gia' in NEWS_SOURCES/);
});

test('viola: i feed ticinesi in un altro cantone (zh) restano vietati da D6', () => {
  for (const url of TI_SHARED_NEWS_FEEDS.TI) {
    const doc = clone();
    canton(doc, 'ZH').newsSources.push({ ...firstNews(doc, 'ZH'), url });
    expectViolation(doc, new RegExp(`ZH: newsSources ${url.replaceAll('.', '\\.')}: gia' in NEWS_SOURCES`));
  }
});

test('viola: i feed ticinesi ripetuti due volte in TI sono URL duplicati, l\'eccezione non copre il duplicato', () => {
  const doc = clone();
  const dup = TI_SHARED_NEWS_FEEDS.TI[0];
  canton(doc, 'TI').newsSources.push({ ...canton(doc, 'TI').newsSources.find((src) => src.url === dup) });
  expectViolation(doc, /TI: newsSources: URL duplicato/);
});

test('viola: fonte in attesa di decisione robots rientrata fra le news dello stesso cantone', () => {
  const doc = clone();
  const c = canton(doc, 'AG');
  const p = {
    url: 'https://pending.example/news',
    publisher: 'Pending example',
    kind: 'media',
    language: 'de',
    intendedBucket: 'news',
    blockedAgents: ['GPTBot'],
    robotsRule: 'User-agent: GPTBot -> Disallow: /',
    robotsCheckedAt: '2026-10-08',
    items7d: 0,
    origin: 'sources',
  };
  c.ownerDecisionPending = [p];
  c.newsSources.push({ ...c.newsSources[0], url: p.url });
  expectViolation(doc, /AG: ownerDecisionPending: URL duplicato/);
});

test('viola: host bloccato ai bot AI usato da un ALTRO cantone', () => {
  const doc = clone();
  const blocked = {
    url: 'https://blocked.example/news',
    publisher: 'Blocked example',
    kind: 'media',
    language: 'de',
    intendedBucket: 'news',
    blockedAgents: ['*'],
    robotsRule: 'User-agent: * -> Disallow: /',
    robotsCheckedAt: '2026-10-08',
    items7d: 0,
    decision: 'exclude',
    decisionAt: '2026-10-08',
    origin: 'rejected',
    reason: 'robotsAiDisallow',
  };
  canton(doc, 'AG').rejectedSources = [blocked];
  const host = new URL(blocked.url).hostname;
  canton(doc, 'ZH').newsSources.push({ ...firstNews(doc, 'ZH'), url: `https://${host}/qualunque-altro-path.rss` });
  expectViolation(doc, new RegExp(`ZH: newsSources https://${host.replace(/\./g, '\\.')}/qualunque-altro-path\\.rss: host bloccato`));
});

test('viola: cronMinute duplicato o riservato a generate-article.yml', () => {
  const doc = clone();
  canton(doc, 'GR').cronMinute = canton(doc, 'TI').cronMinute;
  canton(doc, 'UR').cronMinute = 37;
  expectViolation(doc, /cronMinute \d+ gia' usato/);
  expectViolation(doc, /UR: cronMinute 37 collide/);
});

test('viola: dailyBudget fuori dalla tabella D19', () => {
  const doc = clone();
  canton(doc, 'SH').dailyBudget = 5;
  expectViolation(doc, /SH: dailyBudget 5 != 4 \(D19\)/);
});

test('viola: il calendario del profilo e\' orario per tutti (F3.A.4), la cadenza di base la applica admit', () => {
  const doc = clone();
  canton(doc, 'TI').cadenceHours = 6;
  expectViolation(doc, /TI: cadenceHours 6 != 1: il calendario e' orario per tutti/);
  assert.deepEqual(validateCantonSections(clone(), CTX).filter((e) => /cadenceHours|HIGH_CADENCE/.test(e)), [], 'il profilo reale e\' conforme');
  // Il budget alto (24) sta fra il budget di base e gli slot al giorno del calendario.
  const slow = clone();
  canton(slow, 'GR').cadenceHours = 24;
  expectViolation(slow, /GR: cadenceHours 24 != 1/);
  expectViolation(slow, /GR: HIGH_CADENCE_DAILY_BUDGET 24 deve stare fra il budget di base 4 e gli slot al giorno 1/);
});

test('viola: enum non validi e dato di categoria fra le news', () => {
  const doc = clone();
  const s = firstNews(doc, 'VD');
  s.parser = 'regex';
  s.kind = 'carburanti';
  s.topics = ['meteo'];
  s.quirks = { ...s.quirks, inventato: true };
  expectViolation(doc, /parser "regex" non valido/);
  expectViolation(doc, /kind "carburanti" e' un dato di categoria/);
  expectViolation(doc, /topics non validi/);
  expectViolation(doc, /quirk sconosciuto "inventato"/);
});

test('viola: filterByCanton deve essere un gruppo reale e proprietario della fonte', () => {
  let doc = clone();
  const source = firstNews(doc, 'NW');
  source.quirks = { ...source.quirks, filterByCanton: 'ZZ' };
  expectViolation(doc, /NW: newsSources .*filterByCanton="ZZ" non e' un codice cantonale/);
  doc = clone();
  firstNews(doc, 'NW').quirks = { ...firstNews(doc, 'NW').quirks, filterByCanton: 'OW' };
  expectViolation(doc, /NW: newsSources .*filterByCanton="OW" non coincide col profilo proprietario NW/);
});

test('viola: articlePathPattern non ancorato, non compilabile o su un parser incompatibile (P5b)', () => {
  const htmlSource = (doc) => doc.cantons.flatMap((c) => c.newsSources.map((s) => [c, s])).find(([, s]) => s.parser === 'html-links');
  const rssSource = (doc) => doc.cantons.flatMap((c) => c.newsSources.map((s) => [c, s])).find(([, s]) => s.parser === 'rss');
  let doc = clone();
  htmlSource(doc)[1].quirks.articlePathPattern = 'news/';
  expectViolation(doc, /quirk articlePathPattern="news\/" non valido/);
  doc = clone();
  htmlSource(doc)[1].quirks.articlePathPattern = '^/news/(';
  expectViolation(doc, /quirk articlePathPattern=.* non valido/);
  doc = clone();
  rssSource(doc)[1].quirks.articlePathPattern = '^/news/';
  expectViolation(doc, /quirk articlePathPattern non si applica al parser "rss"/);
});

test('viola: urlReusedForDifferentStories diverso da true o da una regex di path, o su html-links (P5b)', () => {
  const find = (doc, parser) => doc.cantons.flatMap((c) => c.newsSources).find((s) => s.parser === parser);
  let doc = clone();
  find(doc, 'rss').quirks.urlReusedForDifferentStories = 'ticker';
  expectViolation(doc, /quirk urlReusedForDifferentStories="ticker" non valido/);
  doc = clone();
  find(doc, 'rss').quirks.urlReusedForDifferentStories = false;
  expectViolation(doc, /quirk urlReusedForDifferentStories=false non valido/);
  doc = clone();
  find(doc, 'html-links').quirks.urlReusedForDifferentStories = true;
  expectViolation(doc, /quirk urlReusedForDifferentStories non si applica al parser "html-links"/);
  doc = clone();
  find(doc, 'rss').quirks.urlReusedForDifferentStories = '^/ticker-';
  assert.deepEqual(validateCantonSections(doc, CTX), []);
});

test('D10: ai-input=no e blocco nominativo altrui non escludono la fonte', () => {
  const doc = clone();
  firstNews(doc, 'NE').quirks.contentSignal = 'ai-train=no, ai-input=no';
  assert.deepEqual(validateCantonSections(doc, CTX), []);
});

test('viola: cantone acceso senza fonti news', () => {
  const doc = clone();
  const c = canton(doc, 'OW');
  c.enabled = true;
  c.newsSources = [];
  expectViolation(doc, /OW: cantone enabled senza newsSources/);
});

test('viola: pendente senza la regola robots che lo giustifica', () => {
  const doc = clone();
  const p = {
    url: 'https://pending.example/news',
    publisher: 'Pending example',
    kind: 'media',
    language: 'de',
    intendedBucket: 'news',
    blockedAgents: ['GPTBot'],
    robotsRule: 'User-agent: GPTBot -> Disallow: /',
    robotsCheckedAt: '2026-10-08',
    items7d: 0,
    origin: 'sources',
  };
  canton(doc, 'SO').ownerDecisionPending = [p];
  p.robotsRule = '';
  p.blockedAgents = [];
  expectViolation(doc, /SO: ownerDecisionPending .*: blockedAgents vuoto/);
  expectViolation(doc, /SO: ownerDecisionPending .*: robotsRule vuota/);
});

test('viola: esclusione definitiva senza motivo o data di decisione', () => {
  const doc = clone();
  const p = canton(doc, 'SH').rejectedSources[0];
  p.reason = 'manuale';
  p.decisionAt = '';
  p.origin = 'sources';
  expectViolation(doc, /SH: rejectedSources .*: reason non valido/);
  expectViolation(doc, /SH: rejectedSources .*: decisionAt non YYYY-MM-DD/);
  expectViolation(doc, /SH: rejectedSources .*: origin deve essere rejected/);
});

test('viola: feedContentOnly con parser Atom o valore diverso da true', () => {
  const doc = clone();
  const source = canton(doc, 'LU').newsSources.find((item) => item.quirks.feedContentOnly);
  source.parser = 'atom';
  source.format = 'atom';
  expectViolation(doc, /LU: newsSources .*: quirk feedContentOnly non si applica al parser "atom"/);

  source.parser = 'rss';
  source.format = 'rss';
  source.quirks.feedContentOnly = false;
  expectViolation(doc, /LU: newsSources .*: quirk feedContentOnly=false non valido/);
});

test('viola: articleContent senza un budget finito di pagine dettaglio', () => {
  const doc = clone();
  const source = canton(doc, 'SH').newsSources.find((item) => item.url === 'https://www.radiomunot.ch/');
  delete source.quirks.maxRequestsPerRun;
  expectViolation(doc, /SH: newsSources .*: articleContent html-text richiede maxRequestsPerRun intero >= 2/);
});

test('viola: articleContent con crawl-delay oltre il limite ha budget effettivo di una richiesta', () => {
  const doc = clone();
  const source = canton(doc, 'SH').newsSources.find((item) => item.url === 'https://www.radiomunot.ch/');
  source.quirks.crawlDelaySeconds = 61;
  expectViolation(doc, /SH: newsSources .*: articleContent html-text .*budget effettivo >= 2/);
});

test('viola: articleDateFromDetail senza budget finito di pagine dettaglio', () => {
  const doc = clone();
  const source = canton(doc, 'SH').newsSources.find((item) => item.url === 'https://www.schaffhausen24.ch/alle-news');
  delete source.quirks.maxRequestsPerRun;
  expectViolation(doc, /SH: newsSources .*articleDateFromDetail html-meta richiede maxRequestsPerRun intero >= 2/);
});

test('viola: dateFromCardLabel con valore diverso o su RSS', () => {
  const find = (doc, parser) => doc.cantons.flatMap((c) => c.newsSources).find((s) => s.parser === parser);
  let doc = clone();
  find(doc, 'html-links').quirks.dateFromCardLabel = 'dxp-typo-label-extra';
  expectViolation(doc, /quirk dateFromCardLabel="dxp-typo-label-extra" non valido/);
  doc = clone();
  find(doc, 'rss').quirks.dateFromCardLabel = 'dxp-typo-label';
  expectViolation(doc, /quirk dateFromCardLabel non si applica al parser "rss"/);
});

test('viola: dateFromCardLabel senza articlePathPattern', () => {
  const doc = clone();
  const source = canton(doc, 'ZG').newsSources.find((s) => s.quirks?.dateFromCardLabel === 'dxp-typo-label');
  delete source.quirks.articlePathPattern;
  expectViolation(doc, /ZG: newsSources .*dateFromCardLabel dxp-typo-label richiede articlePathPattern valido/);
});
