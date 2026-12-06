/**
 * news-scan-section-gates.test.mjs — Fase 1 must filter for the section it is
 * generating for.
 *
 * WHAT WAS BROKEN, MEASURED
 *
 * `scanNewsSources` runs two drops (`filterByAnchor`) and one truncation
 * (`prioritizeFrontalieriHeadlines`) over the raw headline pool. All three
 * were written for the `frontaliere` section and none of them read
 * `IS_FRONTALIERE`, so the `svizzera` section — national by design, whose own
 * classifier prompt opens with "NON sei limitato ai frontalieri" — was being
 * filtered with a cross-border lexicon.
 *
 * Measured 2026-08-10 on 538 real headlines fetched from the reachable
 * NEWS_SOURCES_SVIZZERA:
 *
 *     anchor-gate pass ................. 495 / 538
 *     + TOPICAL_KEYWORDS ...............  77 / 495   (16%)
 *     + SVIZZERA_TOPICAL_KEYWORDS ...... 188 / 495   (38%)
 *
 * and the direction of the error mattered more than the size. Dropped under
 * the frontaliere lexicon: "Svizzera: PIL in crescita", "L'export svizzero in
 * ripresa", "BNS in perdita di mezzo miliardo", "Il franco sempre più forte",
 * "Impennata dei fallimenti in Svizzera", "Iniziativa 10 milioni", "Siccità,
 * aiuti federali per l'agricoltura". Kept: "Il lavoro mortale dei giornalisti
 * in Messico" and "Disinformazione russa colpisce in Francia" — they contain
 * `lavor`. The gate was not merely tight, it was aimed elsewhere, and the pool
 * it produced was rejected 100% by the classifier in run after run.
 *
 * WHAT THIS PINS
 *
 * The claim is symmetric and both halves have to hold, or the fix is a
 * regression in the other direction: national headlines that used to die must
 * survive on `svizzera`, AND cronaca / culture / foreign filler must keep
 * falling on both sections. Loosening until everything passes reintroduces the
 * film-festival articles that burn a whole LLM generation before REGOLA #0
 * rejects them (observed run 31402084443, two generations wasted).
 *
 * EXTRACTION, not import: `create-article.mjs` pulls the whole generator
 * closure (sharp/undici/…) and this repo has no `node_modules` — the same
 * reason blog-title-casing.test.mjs and evergreen-brief-section-aware.test.mjs
 * use this technique. `hasDomainAnchor` IS imported for real: it is the
 * production regex plus the municipality sets, and a re-implementation here
 * could stay green while production drops everything.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasDomainAnchor } from '../scripts/lib/discovery/domainAnchor.mjs';
import { countLocalNewsHits, isLocalNews, joinNewsParts } from '../scripts/lib/local-news.mjs';
import { classifyArticleRelevance, isOffTopicHeadline } from '../scripts/lib/article-relevance-gate.mjs';
import {
  buildCantonProfile,
  cantonClassifierPrompt,
  cantonHeadlineSelectionPrompt,
  cantonPromptLines,
} from '../scripts/lib/canton-section-profile.mjs';
import { joinHeadlineAndLead } from '../scripts/lib/canton-news-anchor.mjs';
import { ARTICLE_SIGNAL_LOG_HELPERS } from './lib/article-signal-log-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CREATE_ARTICLE = path.resolve(HERE, '../scripts/create-article.mjs');
const SRC = readFileSync(CREATE_ARTICLE, 'utf-8');

/**
 * Slice [startMarker … endMarker] inclusive, loudly if any delimiter moved.
 * `through` forces the slice past an intermediate declaration, so a block that
 * happens to contain an earlier closing brace is not cut short.
 */
function slice(startMarker, endMarker, through) {
  const start = SRC.indexOf(startMarker);
  if (start === -1) {
    throw new Error(`delimitatore iniziale non trovato in create-article.mjs: ${JSON.stringify(startMarker)} — aggiornare questo test`);
  }
  let from = start + startMarker.length;
  if (through) {
    const mid = SRC.indexOf(through, from);
    if (mid === -1) {
      throw new Error(`delimitatore intermedio non trovato dopo ${JSON.stringify(startMarker)}: ${JSON.stringify(through)} — aggiornare questo test`);
    }
    from = mid + through.length;
  }
  const end = SRC.indexOf(endMarker, from);
  if (end === -1) {
    throw new Error(`delimitatore finale non trovato dopo ${JSON.stringify(startMarker)}: ${JSON.stringify(endMarker)} — aggiornare questo test`);
  }
  return SRC.slice(start, end + endMarker.length);
}

// The lexicons + the two predicates that read them. One contiguous block, and
// it has to run past `sectionTopicalKeywords` to reach `countTopicalHits`.
const LEXICON_SRC = slice('const TOPICAL_KEYWORDS = [', '\n}\n', 'function countTopicalHits(');
// `filterByAnchor` is a closure inside scanNewsSources; the two env consts it
// closes over sit immediately above it, so the block starts there.
const FILTER_SRC = slice('const dropAnchorless = ', '\n  };\n');
// The boost/truncate pass.
const PRIORITIZE_SRC = slice('const FRONTALIERI_KEYWORDS = [', '\n}\n');

assert.match(LEXICON_SRC, /function countTopicalHits\(/, 'il blocco lessico deve arrivare fino a countTopicalHits — delimitatori da aggiornare');
assert.match(FILTER_SRC, /const filterByAnchor = \(list\) => \{/, 'il blocco filtro deve contenere filterByAnchor — delimitatori da aggiornare');
assert.match(PRIORITIZE_SRC, /function prioritizeFrontalieriHeadlines\(/, 'il blocco prioritize deve contenere la funzione — delimitatori da aggiornare');

/**
 * Evaluates the three blocks with the module-scope names they close over
 * injected, for one section.
 */
function loadGates(section, cantonProfile = null) {
  const isFrontaliere = section === 'frontaliere';
  const isCanton = cantonProfile !== null;
  const logs = [];
  const runReport = { headlines: {} };
  const api = new Function(
    'IS_FRONTALIERE',
    'IS_CANTON',
    'SECTION_PROFILE',
    'CANTON_LINES',
    'SECTION_NAME',
    'hasDomainAnchor',
    'RUN_REPORT',
    'console',
    'isLocalNews',
    'countLocalNewsHits',
    'isOffTopicHeadline',
    'joinNewsParts',
    'safeTopicSelectionLogLabel',
    'joinHeadlineAndLead',
    `${LEXICON_SRC}\n${FILTER_SRC}\n${PRIORITIZE_SRC}\nreturn {
       TOPICAL_KEYWORDS, SVIZZERA_TOPICAL_KEYWORDS, FRONTALIERI_KEYWORDS,
       FRONTALIERE_ADMISSION_KEYWORDS, FRONTALIERE_EVENTS_CULTURE_KEYWORDS,
       hasTopicalSignal, countTopicalHits, filterByAnchor,
       hasAdmissionSignal, countAdmissionHits,
       prioritizeFrontalieriHeadlines,
     };`,
  )(
    isFrontaliere,
    isCanton,
    cantonProfile ?? { kind: isFrontaliere ? 'frontaliere' : 'national' },
    isCanton ? cantonPromptLines(cantonProfile) : null,
    section,
    hasDomainAnchor,
    runReport,
    { error: (...a) => logs.push(a.join(' ')) },
    isLocalNews,
    countLocalNewsHits,
    isOffTopicHeadline,
    joinNewsParts,
    ARTICLE_SIGNAL_LOG_HELPERS.safeTopicSelectionLogLabel,
    joinHeadlineAndLead,
  );
  return { ...api, logs, runReport, cantonProfile };
}

/**
 * Il gate di una sezione cantonale, col profilo VERO costruito sul lessico
 * nazionale VERO (estratto qui sopra), come fa buildSectionProfile in
 * create-article.mjs.
 */
function loadCantonGates(section) {
  const base = loadGates('svizzera');
  const profile = buildCantonProfile(section, {
    nationalTopicalKeywords: base.SVIZZERA_TOPICAL_KEYWORDS,
    nationalAdmissionKeywords: base.SVIZZERA_TOPICAL_KEYWORDS.filter((k) => !base.FRONTALIERE_EVENTS_CULTURE_KEYWORDS.has(k)),
  });
  return loadGates(section, profile);
}

const FRONT = loadGates('frontaliere');
const CH = loadGates('svizzera');

// URLs are opaque on purpose, and that is not a shortcut: rsi.ch — the source
// that carries most of this section's pool — publishes every article under
// `/s/<id>`, so the topical decision rests on the headline alone, while the
// `.ch` host is what satisfies the anchor. Fixtures with a `/economia/` path
// would smuggle a `economi` hit into the URL and quietly prove nothing.
let _id = 3940000;
const h = (headline) => ({ headline, url: `https://www.rsi.ch/s/${_id++}` });

// ── The corpus. Real headlines from the 2026-08-10 fetch, verbatim. ────────

// National agenda: the classifier prompt for `svizzera` lists economy, federal
// tax, health insurance, cost of living, votes, BNS, federal statistics.
// Every one of these was dropped by the frontaliere topical lexicon.
const NATIONAL = [
  h('Svizzera: PIL in crescita'),
  h('L’export svizzero in ripresa nel secondo trimestre, ma giugno è in rosso'),
  h('BNS in perdita di mezzo miliardo nel primo trimestre'),
  h('Il franco sempre più forte: ai massimi di sempre sull’euro'),
  h('Impennata dei fallimenti in Svizzera nel 2025'),
  h('Leggero aumento dei prezzi in Svizzera'),
  h('KOF, prospettive congiunturali 2026 incoraggianti'),
  h('Iniziativa 10 milioni: il limite demografico ha spaventato gli elettori'),
  h('Rösti: gli obiettivi climatici rischiano di non venir rispettati'),
  h('Siccità, aiuti federali per l’agricoltura'),
  h('Dazi USA, Parmelin: “Attendiamo segnali da Washington”'),
  h('La RUAG ha ceduto al ricatto degli hacker'),
];

// Cronaca, culture, sport, weather, foreign filler. These must keep falling on
// BOTH sections: they are what the topical gate exists for.
const EXTRANEOUS = [
  h('A Basilea sono nati sei “ghepardini”'),
  h('Circo Knie, motociclista si ferisce durante un numero'),
  h('Grigioni, morto un parapendista 24enne'),
  h('L’incredibile amicizia tra un uomo e una leonessa'),
  h('Vespe sempre più presenti nelle case svizzere'),
  h('Berna, stop alle esercitazioni dei pompieri con fuoco vero'),
];

// ── 1. The lexicon is chosen by section ───────────────────────────────────

test('svizzera: national headlines the frontaliere lexicon drops now survive', () => {
  const survived = [];
  const stillDropped = [];
  for (const item of NATIONAL) {
    const text = `${item.headline} ${item.url}`;
    assert.equal(
      FRONT.hasTopicalSignal(text), false,
      `il corpus di questo test vale solo se "${item.headline}" cade davvero sotto il lessico frontaliere — se ora passa, il corpus va rinnovato`,
    );
    (CH.hasTopicalSignal(text) ? survived : stillDropped).push(item.headline);
  }
  assert.deepEqual(
    stillDropped, [],
    'ogni headline di agenda nazionale deve superare il gate topicale sulla sezione svizzera',
  );
  assert.equal(survived.length, NATIONAL.length);
});

test('extraneous headlines keep falling on BOTH sections — this is not a blanket loosening', () => {
  for (const item of EXTRANEOUS) {
    const text = `${item.headline} ${item.url}`;
    assert.equal(FRONT.hasTopicalSignal(text), false, `frontaliere: "${item.headline}" non deve passare`);
    assert.equal(CH.hasTopicalSignal(text), false, `svizzera: "${item.headline}" non deve passare`);
  }
});

test('the frontaliere lexicon is untouched — the national list extends it, never replaces it', () => {
  for (const k of FRONT.TOPICAL_KEYWORDS) {
    assert.ok(
      CH.SVIZZERA_TOPICAL_KEYWORDS.includes(k),
      `la sezione nazionale non può essere più stretta di quella frontaliere: manca "${k}"`,
    );
  }
  assert.ok(
    CH.SVIZZERA_TOPICAL_KEYWORDS.length > FRONT.TOPICAL_KEYWORDS.length,
    'la lista nazionale deve aggiungere qualcosa',
  );
  // A frontaliere headline must still read as topical on the frontaliere
  // section: the extension must not have shifted the default.
  assert.equal(FRONT.hasTopicalSignal('Ristorni ai frontalieri, nuovo accordo fiscale'), true);
});

// Owner decision 2026-09-25: road closures on the commute, job cuts at
// employers in Ticino and the cantonal budget are frontaliere news even when
// the headline does not say "frontalieri". Run 36096755072 lost all eight of
// its news headlines to exactly these topics. The ones below carry none of
// the older work/fiscal/commute stems, so they fell under the lexicon before.
test('frontaliere: commute disruptions, Ticino job cuts and the cantonal budget pass the topical gate', () => {
  for (const headline of [
    'Cavalcavia Boesio, deviazioni a Laveno Mombello fino a fine mese',
    'Neggia-Fosano, chiusura notturna della cantonale',
    'Castronno, cantiere sulla SS 341 per due settimane',
    'FFS Cargo riorganizza: 80 dipendenti a Bellinzona in attesa',
    'Preventivo 2027: il Cantone chiude con un deficit di 120 milioni',
  ]) {
    assert.equal(FRONT.hasTopicalSignal(`${headline} https://www.rsi.ch/s/1`), true, `frontaliere: "${headline}" deve passare`);
  }
  // Cronaca pura resta fuori: niente stem generico `strad`.
  assert.equal(FRONT.hasTopicalSignal('Incidente stradale a Lugano, nessun ferito grave'), false);
});

// ── 2. Substring traps ────────────────────────────────────────────────────
//
// The lexicons are matched with `String.includes`, so a stem like `oro` would
// fire on "lavoro" and `utile` on "inutile". The national list was written
// around those; without this test the next person to extend it has no way to
// know that constraint exists.

test('the national lexicon avoids the Italian substring traps', () => {
  for (const trap of ['oro', 'utile', 'fusion', 'import', 'volo', 'legge', 'cure', 'interess', 'divis', 'pil']) {
    assert.ok(
      !CH.SVIZZERA_TOPICAL_KEYWORDS.includes(trap),
      `"${trap}" è uno stem-trappola (matcha lavoro/inutile/confusione/importante/volontario/leggere/sicure): usare una forma più lunga`,
    );
  }
  assert.equal(
    CH.hasTopicalSignal('Una polemica inutile e la confusione totale'), false,
    'inutile/confusione non devono essere letti come segnale economico',
  );
  assert.equal(
    CH.hasTopicalSignal('Un volontario racconta: è importante leggere le regole'), false,
    'volontario/importante/leggere non devono essere letti come segnale economico',
  );
});

// ── 3. filterByAnchor end to end ──────────────────────────────────────────

test('filterByAnchor: the same mixed pool yields the national agenda on svizzera and nothing on frontaliere', () => {
  const pool = [...NATIONAL, ...EXTRANEOUS];

  const keptCH = CH.filterByAnchor(pool).map(x => x.headline);
  const keptFront = FRONT.filterByAnchor(pool).map(x => x.headline);

  assert.deepEqual(keptCH, NATIONAL.map(x => x.headline));
  assert.deepEqual(keptFront, [], 'sulla sezione frontaliere questo pool nazionale resta correttamente vuoto');
});

test('filterByAnchor: the anchor drop still applies on the national section', () => {
  // Italian-domestic items from fiscoetasse.com / lavoroediritti.com. They are
  // topical under both lexicons (fisco, lavoro) and have no Swiss nexus at
  // all, so it is the ANCHOR that has to stop them — requiring one is correct
  // for a Swiss national section, which is why that drop was left in place.
  const italianDomestic = [
    {
      headline: 'Assegno di Inclusione, ricarica prima di Ferragosto: ecco chi riceve il pagamento',
      url: 'https://www.lavoroediritti.com/soldi-e-diritti/assegno-inclusione',
    },
    {
      headline: 'Ravvedimento operoso solo per errori e omissioni',
      url: 'https://www.fiscoetasse.com/new-rassegna-stampa/4384-ravvedimento',
    },
  ];
  for (const item of italianDomestic) {
    assert.equal(hasDomainAnchor(`${item.headline} ${item.url}`), false, 'presupposto del test: nessun ancoraggio svizzero');
  }
  assert.deepEqual(CH.filterByAnchor(italianDomestic), []);
  assert.deepEqual(FRONT.filterByAnchor(italianDomestic), []);
});

test('filterByAnchor names the lexicon it used, so a section mismatch is visible in the log', () => {
  const fresh = loadGates('svizzera');
  fresh.filterByAnchor(EXTRANEOUS);
  const topicalLine = fresh.logs.find(l => l.includes('Topical-gate'));
  assert.ok(topicalLine, 'il topical-gate deve loggare gli scarti');
  assert.match(
    topicalLine, /nazionale: svizzera/,
    'la riga diceva "lavoro/fisco/permess/…" anche sulla sezione nazionale: è così che il mismatch è rimasto invisibile per 224 run di log',
  );
});

// ── 4. prioritizeFrontalieriHeadlines ─────────────────────────────────────

test('prioritizeFrontalieriHeadlines is a no-op on the national section', () => {
  // Ten frontalieri hits is the MIN_BOOSTED threshold: above it the function
  // DROPS every non-boosted headline. On the national section that would hand
  // the pool to precisely the topics its classifier prompt rejects by
  // construction ("appartengono a una sezione separata") — a guaranteed total
  // rejection downstream.
  const pool = [
    ...Array.from({ length: 10 }, (_, i) => h(`Frontalieri, ristorni ${i}`)),
    h('Svizzera: PIL in crescita'),
    h('BNS in perdita di mezzo miliardo'),
  ];

  assert.deepEqual(
    CH.prioritizeFrontalieriHeadlines(pool), pool,
    'la sezione nazionale deve ricevere il pool intatto, nello stesso ordine',
  );

  // …and the frontaliere path must still truncate, or the early return has
  // quietly disabled the boost for the section that needs it.
  const keptFront = FRONT.prioritizeFrontalieriHeadlines(pool);
  assert.equal(keptFront.length, 10);
  assert.ok(keptFront.every(x => x._frontalieriBoosted));
});

// ── 5. Admission vs ranking lexicon (issue #189, then the owner) ────────────
//
// TOPICAL_KEYWORDS admits events/culture content (festival, sagra, …) that
// the downstream frontaliere-density gate (REGOLA #0) had no words for, so a
// Locarno-Film-Festival-shaped source paid for a full generation before
// being rejected. The admission lexicon excludes those 8 tokens while the
// ranking lexicon (TOPICAL_KEYWORDS itself) keeps them.
//
// Since 2026-09-25 the owner makes LOCAL cronaca nera, sport, culture and road
// accidents publishable on this section, and the judges downstream admit them
// in Ticino and in the provinces of Varese, Como and VCO. They enter admission
// through lib/local-news.mjs, which checks the kind AND the place: in the area
// they are admitted, anywhere else the #189 rule still holds.

test('the admission lexicon drops the events/culture tokens the ranking lexicon keeps', () => {
  const eventsCultureTokens = [
    'festival', 'sagra', 'mercatin', 'fiera', 'manifestazion',
    'spettacol', 'rassegna', 'concert',
  ];
  for (const tok of eventsCultureTokens) {
    assert.ok(FRONT.TOPICAL_KEYWORDS.includes(tok), `presupposto del test: "${tok}" deve restare nella lista di ranking`);
    assert.ok(
      !FRONT.FRONTALIERE_ADMISSION_KEYWORDS.includes(tok),
      `"${tok}" non deve ammettere da solo: fuori dall'area locale REGOLA #0 lo rigetta comunque`,
    );
  }
});

test('local cronaca, road accidents, sport and culture are admitted on frontaliere, in the area', () => {
  for (const text of [
    'Ecco i vincitori del Locarno Film Festival 2026',
    'Incidente stradale a Lugano, nessun ferito grave',
    'Rapina in gioielleria a Chiasso, due arresti',
    'Hockey, l\'HC Lugano vince il derby con l\'Ambrì',
    'Furto a Domodossola, fermato un uomo',
  ]) {
    assert.equal(FRONT.hasAdmissionSignal(text), true, `non ammesso sulla sezione frontaliere: ${text}`);
  }
});

test('the same kinds of news outside the area stay out, whatever the anchor gate says', () => {
  // The anchor gate accepts Zurich, Bern and the border comuni of Sondrio and
  // Lecco: the place is decided by lib/local-news.mjs, not by the anchor.
  for (const text of [
    'Grande festival internazionale a Zurigo, fiera con migliaia di visitatori',
    'Arresto a Sondrio per spaccio',
    'Concerto a Lecco sabato sera',
  ]) {
    assert.equal(FRONT.hasAdmissionSignal(text), false, `ammesso fuori dall'area: ${text}`);
  }
});

test('filterByAnchor on frontaliere admits an anchored festival headline in the area', () => {
  const festival = h('Ecco i vincitori di Open Doors 2026, tra fiere e rassegne culturali a Locarno');
  assert.deepEqual(FRONT.filterByAnchor([festival]), [festival]);
});

test('filterByAnchor on frontaliere anchors a Ticino place that only the BFS list knows', () => {
  // Review of PR #1871: hasDomainAnchor does not know Cadenazzo or Pregassona
  // so a local story named only by them died at the anchor drop.
  const local = [
    h('Incendio in un capannone a Cadenazzo, nessun ferito'),
    h('Furto in un negozio di Pregassona, fermato un uomo'),
  ];
  for (const item of local) {
    assert.equal(hasDomainAnchor(item.headline), false, `presupposto del test: ${item.headline}`);
  }
  assert.deepEqual(FRONT.filterByAnchor(local), local);
  // The svizzera section keeps its own anchor gate.
  assert.deepEqual(CH.filterByAnchor(local), []);
});

test('admission is unchanged on svizzera: no downstream density gate exists there for events/culture', () => {
  const text = 'Grande festival internazionale a Zurigo, fiera con migliaia di visitatori';
  assert.equal(
    CH.hasAdmissionSignal(text), CH.hasTopicalSignal(text),
    'la sezione nazionale non ha un gate REGOLA #0 sulla density frontaliere: ammissione e ranking restano la stessa lista',
  );
});

test('a genuine frontaliere headline is still admitted, not just ranked', () => {
  assert.equal(FRONT.hasAdmissionSignal('Ristorni ai frontalieri, nuovo accordo fiscale'), true);
});

// ── 6. SOURCE_DROP_OFF_TOPIC pre-flight (issue #210) ────────────────────────
//
// `generateAndValidateArticle()` runs a cheap pre-LLM check on the scraped
// source page, gated by `SOURCE_DROP_OFF_TOPIC`: if `countAdmissionHits
// (pageContent)` is 0, the headline is skipped before the first paid call.
// #185 rewrote `countTopicalHits`/`hasTopicalSignal` to read
// `sectionTopicalKeywords(national)`, and #194 swapped this exact call site
// from `countTopicalHits` to `countAdmissionHits` (issue #189, admission vs
// ranking split) — neither PR passed a `national` argument at the call site
// itself, and #185's own "Non implementato" flagged that as unverified. It
// is not an oversight: both `sectionTopicalKeywords` and
// `sectionAdmissionKeywords` default `national` to `!IS_FRONTALIERE` when the
// argument is omitted, so the single-arg call already resolves to the right
// lexicon per section — the gate was never section-blind on `main`, it just
// had no test pinning that the default carries through this call site.

test('the SOURCE_DROP_OFF_TOPIC call site passes no `national` argument, relying on the section default', () => {
  assert.match(
    SRC, /const sourceHits = countAdmissionHits\(pageContent\);/,
    'il pre-flight deve restare a un solo argomento: un secondo argomento hardcoded (es. `, false`) lo renderebbe di nuovo section-blind',
  );
});

test('SOURCE_DROP_OFF_TOPIC: a national-agenda source page is admitted on svizzera, not on frontaliere', () => {
  const pageBody = "Il Consiglio federale ha annunciato nuove misure sul debito pubblico e sul potere d'acquisto, "
    + "mentre la BNS segnala un rallentamento della congiuntura e dell'export verso l'Unione europea.";
  assert.equal(
    FRONT.countAdmissionHits(pageBody), 0,
    'presupposto del test: nessun termine ammissibile frontaliere in questo corpo pagina',
  );
  assert.ok(
    CH.countAdmissionHits(pageBody) > 0,
    'la sezione nazionale deve trovare un segnale ammissibile in un corpo pagina di agenda nazionale',
  );
});

test('SOURCE_DROP_OFF_TOPIC: a road accident page is admitted on frontaliere, still dropped on svizzera', () => {
  const pageBody = "Incidente stradale a Lugano, nessun ferito grave, la circolazione è ripresa dopo un'ora.";
  assert.ok(FRONT.countAdmissionHits(pageBody) > 0, 'la cronaca locale è pubblicabile sulla sezione frontaliere');
  assert.equal(
    CH.countAdmissionHits(pageBody), 0,
    'il gate deve continuare a scartare la cronaca pura sulla sezione nazionale',
  );
});

test('SOURCE_DROP_OFF_TOPIC: a page with no work, fiscal, commute or local-news signal is still dropped', () => {
  const pageBody = 'Una chiesetta ortodossa macedone apre le porte ai fedeli della regione.';
  assert.equal(FRONT.countAdmissionHits(pageBody), 0);
});

// ── Sezioni cantonali (P6b) ────────────────────────────────────────────────
//
// Le fonti cantonali sono tedesche e francesi: con il solo lessico nazionale
// (italiano) il gate topicale le scarterebbe TUTTE. Il profilo cantonale
// aggiunge i termini DE/FR e il nome del cantone, e ammette la cronaca solo se
// nel cantone e con impatto pratico. Le headline sono quelle reali delle fonti
// BE del profilo (be.ch, bern.ch, ajour.ch) il 2026-10-05.

const BE = loadCantonGates('canton-be');
const beHeadline = (headline, url = 'https://www.bern.ch/mediencenter/x') => ({ headline, url });
const LU = loadCantonGates('canton-lu');

test('canton-be: lavoro, fisco, governo cantonale e mobilita\' in tedesco/francese passano il gate topicale', () => {
  for (const t of [
    'Regierungsrat erhöht den Steuerfuss nicht',
    'Biel: Umgestaltung des Knotens Reuchenettestrasse kommt voran – Umleitung ab Montag',
    'Le Conseil-exécutif adopte le budget 2027',
    'Grenzgänger: neue Regeln bei der Quellensteuer',
  ]) {
    assert.ok(BE.hasAdmissionSignal(`${t} https://www.be.ch/x`), `scartata: ${t}`);
  }
});

test('canton-be: cronaca senza impatto pratico resta fuori, con impatto pratico nel cantone entra', () => {
  assert.equal(BE.hasAdmissionSignal('Thun: Einbrecher in Einfamilienhaus festgenommen'), false);
  assert.equal(BE.hasAdmissionSignal('Fussball: YB gewinnt gegen Basel'), false);
  assert.equal(BE.hasAdmissionSignal('Thun: nach Unfall bleibt die Strasse bis Mittag gesperrt'), true);
});

test('canton-be: il gate di ancora vuole il cantone, non il lessico Ticino/confine', () => {
  BE.runReport.headlines = {};
  const kept = BE.filterByAnchor([
    beHeadline('Thun: Strasse wegen Bauarbeiten gesperrt', 'https://www.example-news.ch/a'),
    beHeadline('Kanton Bern: Regierungsrat erhöht den Steuerfuss nicht', 'https://www.bern.ch/mediencenter/b'),
    beHeadline('Zürich: neue Tramlinie gesperrt wegen Bauarbeiten', 'https://www.example-news.ch/c'),
    beHeadline('Regierungsrat erhöht den Steuerfuss nicht', 'https://www.bern.ch/mediencenter/d'),
  ]);
  assert.deepEqual(kept.map((k) => k.url), ['https://www.example-news.ch/a', 'https://www.bern.ch/mediencenter/b']);
  assert.ok(BE.logs.some((l) => /Anchor-gate: 2 headline scartate \(nessun luogo del Canton Berna/.test(l)), BE.logs.join('\n'));
});

test('canton-be: i rami nazionale e frontaliere NON cambiano con la sezione cantonale nello stesso file', () => {
  // Stesso testo, tre sezioni: le due storiche rispondono come prima del P6b.
  const t = 'Regierungsrat erhöht den Steuerfuss nicht';
  assert.equal(FRONT.hasAdmissionSignal(t), false);
  assert.equal(CH.hasAdmissionSignal(t), false);
  assert.equal(BE.hasAdmissionSignal(t), true);
  // E con `national` esplicito il ramo cantonale non interviene.
  assert.equal(BE.hasAdmissionSignal(t, true), CH.hasAdmissionSignal(t, true));
  assert.equal(BE.countTopicalHits('Svizzera: PIL in crescita', false), FRONT.countTopicalHits('Svizzera: PIL in crescita', false));
});

test('canton-lu: il gate usa la pagina-fonte scoped, ma non promuove un feed regionale', () => {
  const scopedNau = {
    headline: 'Qualitätsarbeit und Schulentwicklung rücken näher zusammen',
    url: 'https://www.nau.ch/politik/regional/qualitaetsarbeit-67180739',
    _cantonSourceUrl: 'https://www.nau.ch/ort/luzern',
  };
  assert.deepEqual(LU.filterByAnchor([scopedNau]), [scopedNau]);

  const broadTele1 = {
    headline: 'Nachrichten',
    url: 'https://www.tele1.ch/nachrichten/nachrichten-165669749',
    _cantonSourceUrl: 'https://www.tele1.ch/sitemap-news.xml',
  };
  assert.deepEqual(LU.filterByAnchor([broadTele1]), [], 'il sitemap regionale resta soggetto all\'ancora del testo');
  assert.match(SRC, /_cantonSourceUrl: source\.url/);
});

// ── canton-ti: cronaca, sport e cultura locali del Ticino ───────────────────
//
// Decisione del proprietario del 2026-12-05: canton-ti ammette cronaca, sport,
// cultura ed eventi locali, SOLO del Ticino, come la sezione frontaliere dal
// 2026-09-25. Gli altri 23 cantoni restano sul perimetro di prima: cronaca solo
// con impatto pratico. Le headline sono quelle REALI scartate dal pre-spend
// nella run 47437940123 (workflow ti, 2026-12-04), tali e quali nel log.

const TI = loadCantonGates('canton-ti');
const ZH = loadCantonGates('canton-zh');

const TI_RUN_47437940123 = [
  'Ticino, hacker attaccano due cliniche. Pazienti avvisati: attenzione a messaggi sospetti. E c’è il precedente',
  'laR+ LIVE CONFINE Doppio sequestro di valuta al valico di Brogeda In due operazioni distinte, nei giorni scorsi doganieri e finanzieri di Ponte Chiasso hanno',
  'laR+ LIVE CONFINE In viaggio dal Belgio con 260 ovuli di droga nello zaino Un 33enne nigeriano residente a Roma è stato fermato a Chiasso Brogeda. Era',
];

test('canton-ti: le headline di cronaca locale scartate nella run 47437940123 passano ammissione e ancora', () => {
  for (const headline of TI_RUN_47437940123) {
    const item = { headline, url: 'https://media.laregione.ch/files/domains/laregione.ch/rss/rss_ticino.xml' };
    assert.equal(TI.hasAdmissionSignal(headline), true, `non ammessa: ${headline}`);
    assert.equal(TI.cantonProfile.anchors(headline, item.url), true, `senza ancora: ${headline}`);
    assert.deepEqual(TI.filterByAnchor([item]), [item], `scartata dal gate di scan: ${headline}`);
  }
});

test('canton-ti: cronaca nera, incidenti, sport e cultura del Ticino sono ammessi senza impatto pratico', () => {
  for (const text of [
    'Lugano, rapina in gioielleria: arrestati due uomini',
    'Incidente stradale a Bellinzona, motociclista ferito',
    'Festival di Locarno: il programma della seconda settimana',
    'Hockey, l\'HC Lugano batte l\'Ambrì Piotta nel derby',
    'Furto in un negozio di Pregassona, fermato un uomo',
  ]) {
    assert.equal(TI.hasAdmissionSignal(text), true, `non ammessa su canton-ti: ${text}`);
    assert.equal(TI.cantonProfile.localAdmits(text), true, `localAdmits falso: ${text}`);
  }
});

test('canton-ti: solo il Ticino, non le province italiane di confine (a differenza di frontaliere)', () => {
  for (const text of [
    'Incidente a Como: ferito un motociclista',
    'Furto a Domodossola, fermato un uomo',
    'Rapina a Varese, due arresti',
  ]) {
    assert.equal(FRONT.hasAdmissionSignal(text), true, `presupposto: frontaliere li ammette: ${text}`);
    assert.equal(TI.cantonProfile.localAdmits(text), false, `canton-ti non deve ammettere: ${text}`);
  }
});

test('un altro cantone (zh) rigetta la stessa classe di notizie, in italiano e in tedesco', () => {
  // La stessa cronaca, spostata a Zurigo: nessun impatto pratico, nessun lessico.
  for (const text of [
    'Zurigo, rapina in gioielleria: arrestati due uomini',
    'Zurigo, incidente stradale: motociclista ferito',
    'Zürich: Einbrecher in Wohnung festgenommen',
    'Fussball: der FC Zürich gewinnt das Derby',
  ]) {
    assert.equal(ZH.hasAdmissionSignal(text), false, `canton-zh non deve ammettere: ${text}`);
    assert.equal(ZH.cantonProfile.localAdmits(text), false, `localAdmits vero su canton-zh: ${text}`);
  }
  // E la cronaca del Ticino, per canton-zh, non e' nemmeno del cantone.
  assert.equal(ZH.cantonProfile.localAdmits('Lugano, rapina in gioielleria: arrestati due uomini'), false);
  // Con impatto pratico, nel proprio cantone, resta ammessa come prima.
  assert.equal(ZH.hasAdmissionSignal('Zürich: Strasse nach Unfall gesperrt'), true);
});

test('canton-ti: la cronaca di un altro cantone resta fuori anche se il testo e\' in italiano', () => {
  for (const text of [
    'Zurigo, rapina in gioielleria: arrestati due uomini',
    'Concerto a Zurigo sabato sera',
    'Grande festival internazionale a Zurigo, fiera con migliaia di visitatori',
  ]) {
    assert.equal(TI.cantonProfile.localAdmits(text), false, `ammesso fuori dal Ticino: ${text}`);
  }
});

test('canton-ti: lo sport del Ticino non e\' «fuori tema» nemmeno senza un\'ancora forte', () => {
  // «SAV Vacallo» e «Sam Massagno» sono club del Ticino ma non ancore forti del
  // gate di rilevanza (come Pregassona): senza l'eccezione del Ticino la
  // headline cadrebbe come sport senza nesso, dopo avere superato l'ammissione.
  const ticinoSport = { headline: 'Basket, la SAV Vacallo vince il derby con la Sam Massagno', url: 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml' };
  assert.equal(TI.hasAdmissionSignal(ticinoSport.headline), true, 'presupposto: l\'ammissione lo lascia passare');
  assert.equal(isOffTopicHeadline(ticinoSport.headline), true, 'presupposto: senza eccezione e\' «fuori tema»');
  assert.deepEqual(TI.filterByAnchor([ticinoSport]), [ticinoSport]);
  // Per le altre sezioni cantonali il filtro e' quello di prima.
  assert.equal(
    isOffTopicHeadline(ticinoSport.headline, { section: 'canton-zh', isInCantonArea: () => true }),
    true,
  );
  const zhSport = { headline: 'Calcio, il Wil batte il Winterthur nel derby', url: 'https://www.zh.ch/de/news' };
  assert.deepEqual(ZH.filterByAnchor([zhSport]), []);
  assert.match(SRC, /const offTopicOptions = IS_CANTON && SECTION_PROFILE\.localNews/);
  assert.match(SRC, /isOffTopicHeadline\(h\.headline \|\| '', offTopicOptions && \{ \.\.\.offTopicOptions, lead: h\.lead \|\| '' \}\)/);
});

// Revisione della PR #106 del corpus: ammissione, filtro di scan e gate finale
// leggono lo stesso criterio (isTicinoLocalNews) sullo sport: la sede non basta.
test('canton-ti: ammissione, filtro «fuori tema» di scan e gate finale danno lo stesso verdetto sullo sport', () => {
  const rows = [
    // [titolo, sport del Ticino?]
    ['Tennis: Novara batte Monza a Tenero', false],
    ["Hockey: l'Ambrì batte il Lugano alla Valascia", true],
    ['Tennis: il ticinese Rossi vince a Tenero', true],
    ['Basket, la SAV Vacallo vince il derby con la Sam Massagno', true],
    ["Hockey, l'HC Lugano batte l'Ambrì Piotta nel derby", true],
  ];
  const isInCantonArea = (_code, text) => TI.cantonProfile.isLocalArea(text);
  for (const [title, ticino] of rows) {
    const item = { headline: title, url: 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml' };
    // 1. ammissione deterministica e gate di scan (anchor + topical + fuori tema).
    assert.equal(TI.cantonProfile.localAdmits(title), ticino, `localAdmits: ${title}`);
    assert.equal(TI.filterByAnchor([item]).length === 1, ticino, `filterByAnchor: ${title}`);
    // 2. filtro «fuori tema» e gate finale della sezione: stesso verdetto.
    assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), !ticino, `isOffTopicHeadline: ${title}`);
    const final = classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title, isInCantonArea });
    assert.equal(final.relevant, ticino, `gate finale: ${title}`);
  }
  // 3. REGOLA #0, pre-spend, selezione e fact-check dicono la stessa cosa a parole.
  const lines = cantonPromptLines(TI.cantonProfile);
  const judges = {
    classifier: cantonClassifierPrompt(TI.cantonProfile, { headline: 'x', sourceHint: '', summary: '' }),
    selection: cantonHeadlineSelectionPrompt(TI.cantonProfile, { headlineList: 'H1 » x', recentArticles: '', jsonQuoteSafetyRule: '' }),
    regola0: lines.topicalRelevanceGate(true),
    factCheck: lines.factCheckRelevance(false),
  };
  for (const [name, text] of Object.entries(judges)) {
    assert.match(text, /conta la squadra o l'atleta del Canton Ticino, non la sola sede|squadre e atleti estranei al Canton Ticino/, `${name} non dice che la sede non basta`);
  }
  // Gli altri 23 cantoni: nessun cambiamento di verdetto sul gate finale.
  assert.equal(classifyArticleRelevance({ section: 'canton-zh', id: 'sport', title: 'Tennis: Novara batte Monza a Tenero', isInCantonArea }).relevant, false);
});

// Revisione PR #106 (02:45Z): il soggetto ticinese si valuta su titolo + lead, lo stesso
// testo dell'ammissione, in ammissione, filtro «fuori tema» di scan e gate finale.
test('canton-ti: titolo senza club + lead con il club ticinese passa in ammissione, scan e gate finale', () => {
  const isInCantonArea = (_code, text) => TI.cantonProfile.isLocalArea(text);
  const url = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml';
  const rows = [
    // [titolo, lead, sport del Ticino?]
    ['Hockey: derby deciso ai rigori', "L'HC Lugano batte lo Zurigo", true],
    ['Hockey: derby deciso ai rigori', 'Una serata di festa per il pubblico di casa', false],
    ['Tennis: finale a Tenero', 'Novara batte Monza a Lugano', false],
    ['Hockey: derby deciso ai rigori', 'Novara batte Monza a Lugano', false],
  ];
  for (const [headline, lead, ticino] of rows) {
    const item = { headline, lead, url };
    // 1. ammissione e anchor-gate di scan (ammissione + «fuori tema» con il lead).
    assert.equal(TI.hasAdmissionSignal(joinNewsParts(headline, url, lead)), ticino, `ammissione: ${headline} / ${lead}`);
    assert.equal(TI.filterByAnchor([item]).length === 1, ticino, `filterByAnchor: ${headline} / ${lead}`);
    // 2. filtro «fuori tema» con il lead.
    assert.equal(isOffTopicHeadline(headline, { section: 'canton-ti', isInCantonArea, lead }), !ticino, `isOffTopicHeadline: ${headline} / ${lead}`);
    // 3. gate finale: titolo + excerpt (il lead) dell'articolo generato.
    const final = classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title: headline, excerpt: lead, isInCantonArea });
    assert.equal(final.relevant, ticino, `gate finale: ${headline} / ${lead}`);
    assert.equal(final.rule, ticino ? undefined : 'fuori-tema', `regola: ${headline} / ${lead}`);
  }
  // Senza lead, il verdetto sul solo titolo e' quello di prima.
  assert.equal(isOffTopicHeadline('Hockey: derby deciso ai rigori', { section: 'canton-ti', isInCantonArea }), true);
  // Il lead non cambia nulla fuori da canton-ti.
  assert.equal(isOffTopicHeadline('Hockey: derby deciso ai rigori', { section: 'canton-zh', isInCantonArea, lead: "L'HC Lugano batte lo Zurigo" }), true);
});

// Revisione PR #106 (02:45Z): la via «impatto pratico» applica la stessa qualificazione
// degli omonimi di confine della cronaca locale.
test('canton-ti: un omonimo di confine senza segno chiuso non entra per impatto pratico', () => {
  const inpatto = 'Incidente a Ponte Tresa, disagi al valico';
  assert.equal(TI.cantonProfile.localAdmits(inpatto), false, 'senza segno non e\' Ticino');
  assert.equal(TI.cantonProfile.localAdmits('Incidente a Ponte Tresa (TI), disagi al valico'), true);
  assert.equal(TI.cantonProfile.localAdmits('Incidente a Ponte Tresa svizzera, disagi al valico'), true);
  assert.equal(TI.cantonProfile.localAdmits('Chiusura del valico di Gaggiolo, disagi per i frontalieri'), false);
  // Un altro luogo del Ticino nella stessa frase non qualifica l'omonimo, ma resta un luogo del Ticino.
  assert.equal(TI.cantonProfile.localAdmits('Disagi a Lugano per la chiusura del valico di Gaggiolo'), true);
  // Per gli altri cantoni nulla cambia.
  assert.equal(ZH.cantonProfile.localAdmits('Zürich: Strasse nach Unfall gesperrt'), true);
});

// Revisione PR #106 (03:24Z): un'unica restrizione del testo per canton-ti
// (restrictTextToTicino) letta da ammissione, ancora, evidenza della fonte e impatto pratico.
test('canton-ti: «Ticino» dentro un toponimo italiano o il fiume non e\' Ticino in nessun punto di decisione', () => {
  const url = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml';
  const P = TI.cantonProfile;
  for (const text of ['Cantiere a Marano Ticino', 'Cantiere a Carbonara al Ticino', 'Piena del fiume Ticino a Pavia', 'Chiusa la strada sulla riva del Ticino a Vigevano']) {
    assert.equal(P.localAdmits(text), false, `localAdmits: ${text}`);
    assert.equal(P.isLocalArea(text), false, `isLocalArea: ${text}`);
    assert.equal(P.anchors(text, url), false, `anchors: ${text}`);
    assert.equal(P.hasSourceGroundedLocalEvidence(text, ''), false, `evidenza: ${text}`);
    assert.deepEqual(TI.filterByAnchor([{ headline: text, url }]), [], `scan: ${text}`);
  }
  // L'ammissione di una cronaca di un toponimo italiano con «Ticino» non scatta per il luogo.
  assert.equal(P.hasAdmission('Rapina a Marano Ticino, arrestati due uomini'), false);
  assert.equal(P.hasAdmission('Rapina a Mendrisio, arrestati due uomini'), true);
  // Un'ancora ticinese vera nella stessa frase resta valida.
  for (const text of ['Bellinzona, piena del Ticino: chiusa la strada', 'Cantiere a Lugano, chiusa la strada']) {
    assert.equal(P.localAdmits(text), true, `localAdmits: ${text}`);
    assert.equal(P.anchors(text, url), true, `anchors: ${text}`);
    assert.equal(P.hasSourceGroundedLocalEvidence(text, ''), true, `evidenza: ${text}`);
  }
  // Gli altri cantoni leggono il testo grezzo come prima.
  assert.equal(ZH.cantonProfile.isLocalArea('Zürich: Strasse nach Unfall gesperrt'), true);
});

// Revisione PR #106 (03:24Z): il club conta solo se partecipa alla gara, in tutti e tre i punti.
test('canton-ti: un club solo nominato (pubblico, tifosi) non e\' sport del Ticino in ammissione, scan e gate finale', () => {
  const isInCantonArea = (_code, text) => TI.cantonProfile.isLocalArea(text);
  const url = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml';
  const rows = [
    ["Calcio: il pubblico dell'FC Lugano celebra la vittoria del Novara", false],
    ["Calcio: tifosi dell'FC Lugano in trasferta a Basilea", false],
    ["Calcio: vittoria dell'FC Lugano contro lo Zurigo", true],
    ["Calcio: l'Ambrì affronta il Davos", true],
    // Il club e' il soggetto grammaticale della frase (d), anche senza un verbo di gara.
    ['Calcio: il Lugano chiude la stagione al terzo posto', true],
    ["Calcio: l'FC Lugano annuncia il nuovo allenatore", true],
  ];
  for (const [headline, ticino] of rows) {
    assert.equal(TI.hasAdmissionSignal(headline), ticino, `ammissione: ${headline}`);
    assert.equal(TI.filterByAnchor([{ headline, url }]).length === 1, ticino, `scan: ${headline}`);
    assert.equal(isOffTopicHeadline(headline, { section: 'canton-ti', isInCantonArea }), !ticino, `fuori tema: ${headline}`);
    assert.equal(classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title: headline, isInCantonArea }).relevant, ticino, `gate finale: ${headline}`);
  }
});

// Revisione PR #106 (04:07Z): tre CLASSI, una funzione ciascuna, lo stesso verdetto nei tre punti.
// Sport: `sportEventTerm` riconosce lo sport per struttura e la sede non e' partecipazione;
// partecipazione: `subjectParticipates`; fiume: il contesto della proposizione.
test('canton-ti: sport per struttura, atleta e club alla pari, fiume dal contesto, in ammissione, scan e gate finale', () => {
  const isInCantonArea = (_code, text) => TI.cantonProfile.isLocalArea(text);
  const url = 'https://media.tio.ch/files/domains/tio.ch/rss/rss_ticino.xml';
  const rows = [
    // Classe 1: il riconoscimento dello sport e' uno, la sede non e' partecipazione.
    ['Novara sconfigge Monza a Lugano', false],
    ['Il Lugano sconfigge il Ginevra 3-1', true],
    ['Derby: Ambrì travolge il Lugano', true],
    ['Partita a Lugano tra Como e Varese', false],
    ['Novara piega Monza alla Cornèr Arena', false],
    ['Como cede alla Pro Patria a Mendrisio', false],
    // Classe 2: l'atleta e' trattato come il club.
    ['La ticinese Lara Rossi vince a Sankt Moritz', true],
    ['Il ticinese Marco Neri sconfitto in finale', true],
    ['Tifosi di Lara Rossi a Lugano', false],
  ];
  for (const [headline, ticino] of rows) {
    const item = { headline, lead: '', url };
    assert.equal(TI.hasAdmissionSignal(joinNewsParts(headline, url)), ticino, `ammissione: ${headline}`);
    assert.equal(TI.filterByAnchor([item]).length === 1, ticino, `filterByAnchor: ${headline}`);
    // «Tifosi di Lara Rossi a Lugano» non e' sport (nessun segno di gara): il gate lo lascia passare per la sede.
    if (!/Tifosi/.test(headline)) {
      assert.equal(isOffTopicHeadline(headline, { section: 'canton-ti', isInCantonArea }), !ticino, `isOffTopicHeadline: ${headline}`);
      assert.equal(classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title: headline, isInCantonArea }).relevant, ticino, `gate finale: ${headline}`);
    }
  }
  // Classe 3: il fiume.
  const river = [
    ['Piena del Ticino a Pavia', false],
    ['Il Ticino in piena a Bellinzona: evacuazioni', true],
    ['Secca del Ticino, a Sesto Calende', false],
    ['Il Ticino vota sul salario minimo', true],
  ];
  for (const [headline, ticino] of river) {
    assert.equal(TI.hasAdmissionSignal(headline), ticino || false, `ammissione: ${headline}`);
    assert.equal(TI.cantonProfile.isLocalArea(headline), ticino, `isLocalArea: ${headline}`);
    assert.equal(TI.cantonProfile.anchors(headline, url), ticino, `anchors: ${headline}`);
    assert.equal(TI.filterByAnchor([{ headline, url }]).length === 1, ticino, `scan: ${headline}`);
    const final = classifyArticleRelevance({ section: 'canton-ti', id: 'lavoro', title: `${headline}: il lavoro cambia`, isInCantonArea });
    assert.equal(final.relevant, ticino, `gate finale: ${headline}`);
  }
});
