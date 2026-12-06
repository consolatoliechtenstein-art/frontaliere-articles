/**
 * local-news.mjs — the local news the frontaliere section publishes even
 * without a frontaliere angle.
 *
 * Owner decisions of 2026-09-25, in order:
 *  1. «strade chiuse fra cargo e bilancio cantonale sono notizie che
 *     potrebbero essere utili» — commute, jobs in Ticino and the cantonal
 *     budget became a real link (PR #1848, TOPICAL_KEYWORDS and REGOLA #0);
 *  2. «Fai passare anche queste notizie: cronaca nera, sport, cultura e
 *     incidenti stradali» — this module.
 *
 * Narrowed by the GEO audit of 2026-10-31: sport and games of the Italian
 * provinces no longer publish (article-relevance-gate.mjs rejects them after
 * this module admits them). Ticino sport, and cronaca and culture of the whole
 * area, are unchanged.
 *
 * Two questions, both answered deterministically here.
 *
 * WHERE — Ticino and the Italian provinces of Varese, Como and VCO, from
 * complete geographic sources, filtered by canton and province:
 *  - the 100 comuni and 62 localities of the canton Ticino in
 *    generator/data/ticino-municipalities.json (BFS snapshot, copied from the
 *    site's data/canton-municipalities.json);
 *  - the Italian border comuni of generator/data/municipalities.ts, through
 *    the municipality index of topic-coverage-guard.mjs, kept only when their
 *    province is VA, CO or VB;
 *  - the canton and the regions by name (Ticino, Luganese, Mendrisiotto, …).
 * The scan's anchor gate (domainAnchor.mjs) is not enough: it also accepts
 * Zurich, Bern and every border comune of Sondrio, Lecco or Aosta, and it
 * misses 97 of the 162 Ticino names, so on the frontaliere section the scan
 * also anchors a headline that isLocalNews (filterByAnchor). Names that
 * span the border of the area are not used: Lago Maggiore (also Novara), Lario
 * (also Lecco), Gottardo (also Uri), San Bernardino (Graubünden).
 *
 * WHAT — cronaca nera, road accidents, sport, culture and events, matched as
 * word-start stems on normalizeText() output, so a stem never fires inside
 * another word ("sportello", "trasporti", "concertazione"). Stems that are
 * also ordinary words in economic news are left out: "investito" (invested),
 * "rassegna" (rassegna stampa), "esposizione" (esposizione al rischio),
 * "mostra" (the verb), "partita" (partita IVA).
 *
 * BOTH TOGETHER — the kind and the place must describe the same event: they
 * are read sentence by sentence, and a stem takes the place NEAREST to it
 * among the places where the sentence says the event happens («a Chiasso»,
 * «nel Mendrisiotto», a dateline «Lugano, rapina…»). A genitive place (the
 * organiser or the owner: «il Festival del Comune di Lugano a Zurigo») decides
 * only when the sentence names no place of the event («il Festival del film di
 * Locarno»). «Arresto a
 * Milano, ricercato anche in Ticino» is an arrest in Milan. A capitalised
 * word after a preposition that is not in the area counts as a place outside
 * it, unless it is plainly not a place (a road like A2, an acronym, a feast
 * day, an institution) or a river («sul Ticino»). A sentence with no such
 * place does not place its event: «un ticinese arrestato» names a person, not
 * where the arrest happened. Sport is placed by the club: a place of the area
 * named in the sentence outside the venue counts («il Lugano pareggia a
 * Basilea»), the venue alone does not («il Basilea batte lo Young Boys a
 * Lugano»), nor does a demonym («il tennista ticinese vince a Parigi»). URLs
 * are not prose and are left out.
 *
 * TICINO ONLY — owner decision of 2026-12-05. The cantonal section canton-ti
 * publishes the same kinds of local news (cronaca, road accidents, sport,
 * culture and events) but ONLY for Ticino: the Italian provinces of Varese,
 * Como and VCO are not its area. `isTicinoLocalNews` and
 * `countTicinoLocalNewsHits` run the very same reading of kind and place with
 * the area narrowed to the canton (its names, regions and BFS comuni; the
 * names a Ticino place shares with an Italian one are not enough alone: see
 * BORDER_AMBIGUOUS below: they count only with a closed sign right next to
 * the name — «(TI)», «Ponte Tresa svizzera», «lato svizzero», «valico di … verso
 * il Ticino» or an adjacent Ticino comune; another Ticino place elsewhere in the
 * sentence does not qualify them), and
 * `TICINO_LOCAL_NEWS_SECTIONS` names the sections that publish it. Ticino sport
 * is POSITIVE PROOF (`ticinoSportSubject`): the SUBJECT of the match is a club
 * of a closed list (HC Lugano, HC Ambrì-Piotta, FC Lugano, AC Bellinzona, FC
 * Chiasso, FC Locarno, Lugano Tigers, SAV Vacallo…) or an athlete named as
 * Ticino's («<Nome Cognome> ticinese|del Ticino», «il/la ticinese <Nome>»); the
 * venue never counts and neither does a demonym of the crowd. A true Ticino
 * athlete or club that is not named so is lost on purpose (false negatives are
 * accepted, foreign sport in Ticino is not). The other
 * 23 cantonal sections do not: for them a local fact is admitted only with a
 * practical impact (canton-section-profile.mjs).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeText } from './profession-taxonomy.mjs';
import { comuniMentioned, municipalityProvince } from './topic-coverage-guard.mjs';
import { escapeRegExpLiteral } from './escape-regexp.mjs';

export const LOCAL_NEWS_STEMS = Object.freeze([
  // cronaca nera
  'arrest', 'rapin', 'furt', 'omicid', 'accoltell', 'aggredit', 'aggression', 'rissa',
  'spaccio', 'truff', 'polizia', 'carabinier', 'incendi', 'scompars', 'condannat',
  // incidenti stradali
  'incidente', 'incidenti', 'schiant', 'tamponament', 'ribaltat', 'pedon', 'motociclist',
  // sport
  'calcio', 'hockey', 'campionat', 'derby', 'allenator', 'sportiv', 'tennis', 'ciclism',
  'maratona', 'torneo', 'fc lugano', 'hc lugano', 'ambri piotta',
  // cultura ed eventi
  'festival', 'sagra', 'sagre', 'mercatin', 'fiera', 'fiere', 'spettacol', 'concerto',
  'concerti', 'museo', 'musei', 'teatro', 'cinema', 'carnevale', 'cultura', 'cultural',
  'manifestazion',
]);

/**
 * Whole words: a stem would also fire inside «sportello» or «sportivamente»
 * of an unrelated story.
 */
export const LOCAL_NEWS_WORDS = Object.freeze(['sport']);

const escapeRe = (s) => escapeRegExpLiteral(s);
const LOCAL_NEWS_RE = new RegExp(
  `\\b(?:${LOCAL_NEWS_STEMS.map(escapeRe).join('|')}|(?:${LOCAL_NEWS_WORDS.map(escapeRe).join('|')})\\b)`,
);
const STEM_PARTS = LOCAL_NEWS_STEMS.map((stem) => stem.split(' '));
const LOCAL_NEWS_WORD_SET = new Set(LOCAL_NEWS_WORDS);

/** Local clubs: the stem is also the place. */
const LOCAL_TEAM_STEMS = new Set(['fc lugano', 'hc lugano', 'ambri piotta']);

/**
 * Sport is placed by the club, not the venue: «il Lugano pareggia a Basilea»
 * is Ticino sport. A sport stem needs the area anywhere in its sentence.
 */
const SPORT_STEMS = new Set([
  'sport', 'calcio', 'hockey', 'campionat', 'derby', 'allenator', 'sportiv', 'tennis', 'ciclism',
  'maratona', 'torneo',
]);

/** Italian provinces of the area (sigle in generator/data/municipalities.ts). */
export const LOCAL_NEWS_PROVINCES = Object.freeze(['VA', 'CO', 'VB']);
const LOCAL_PROVINCE_SET = new Set(LOCAL_NEWS_PROVINCES);

/** The canton, its regions and the Italian side by name (normalizeText output). */
const TICINO_PLACE_NAMES = [
  'ticino', 'mendrisiotto', 'leventina', 'malcantone', 'vallemaggia', 'valle maggia',
  'tre valli', 'ceresio', 'brogeda', 'gaggiolo',
];
/** The canton and its regions by name, without the names shared with Italy. */
const TICINO_REGION_NAMES = new Set(['ticino', 'mendrisiotto', 'leventina', 'malcantone', 'vallemaggia', 'valle maggia', 'tre valli']);
const AREA_PLACE_NAMES = [...TICINO_PLACE_NAMES, 'varese', 'vco', 'ossola'];
/**
 * Adjectives and demonyms of the area. After a preposition they name a region
 * («nel Luganese», «nel Varesotto»); on their own they name people or things
 * («un ticinese arrestato a Milano») and place no event.
 */
const TICINO_ADJECTIVES = [
  'ticines[ei]', 'luganes[ei]', 'mendrisiott[ai]', 'locarnes[ei]', 'bellinzones[ei]',
];
const AREA_ADJECTIVES = [
  ...TICINO_ADJECTIVES,
  'varesott[oai]', 'varesin[oaie]', 'comasc[oaih]+', 'ossolan[oaie]',
];
const namesRegExp = (names) => new RegExp(`\\b(?:${names.join('|')})\\b`);

/**
 * Border names that are NOT Ticino on their own. Gaggiolo is the crossing of
 * Stabio (CH) and of Cantello (VA); Brogeda is the Como-Brogeda customs on the
 * Italian side as much as the Chiasso one; Ponte Tresa is the Ticino comune
 * and, one bridge away, Lavena Ponte Tresa (VA); Ceresio is the lake of Lugano
 * and Porto Ceresio (VA). For canton-ti (area `ticino`) they place an event in
 * Ticino only when the same sentence also carries a Ticino anchor of its own
 * (Stabio, Chiasso, «Mendrisiotto», «polizia cantonale ticinese»…); alone, or
 * next to an Italian comune, they do not. The frontaliere reading, whose area
 * includes the provinces, is unchanged.
 */
const BORDER_AMBIGUOUS = ['gaggiolo', 'brogeda', 'ceresio', 'ponte tresa'];
const BORDER_AMBIGUOUS_RE = namesRegExp(BORDER_AMBIGUOUS);
/**
 * Italian comuni whose own name holds «Ticino» (the river), normalizeText
 * output: Lombardy (Boffalora sopra Ticino, Bernate Ticino, Vizzola Ticino,
 * Santo Stefano Ticino) and Piedmont (Castelletto sopra Ticino, Marano
 * Ticino). They are not the canton. canton-classifier.mjs keeps its own
 * wider pattern on the original text (it cannot be imported from here: it
 * imports this module).
 */
export const ITALIAN_TICINO_COMUNI = Object.freeze([
  'boffalora sopra ticino', 'bernate ticino', 'vizzola ticino', 'santo stefano ticino',
  'castelletto sopra ticino', 'castelletto ticino', 'marano ticino', 'carbonara al ticino',
]);
/**
 * Italian places whose name contains a Ticino one, blanked before reading for
 * canton-ti: Ponte Chiasso (Como) holds «chiasso», Brissago-Valtravaglia (VA)
 * «brissago», the Tre Valli Varesine «tre valli», the Valle and Parco del
 * Ticino (Lombardy) «ticino», Porto Ceresio and Lavena Ponte Tresa (VA) the
 * border names above.
 */
const ITALIAN_BORDER_HOMONYMS_RE = new RegExp(`\\b(?:lavena ponte tresa|ponte chiasso|brissago valtravaglia|porto ceresio|tre valli varesine|(?:valle|parco|parco lombardo|parco regionale) del ticino|${ITALIAN_TICINO_COMUNI.join('|')})\\b`, 'g');

/**
 * The area a reading is made for. `local` is the one of the frontaliere
 * section (Ticino and the provinces VA, CO, VB); `ticino` is the canton alone
 * (canton-ti): no Italian province, neither by name nor through the border
 * comuni of the municipality index.
 */
const AREAS = Object.freeze({
  local: Object.freeze({
    names: namesRegExp([...AREA_PLACE_NAMES, ...AREA_ADJECTIVES]),
    placeNames: namesRegExp(AREA_PLACE_NAMES),
    provinces: LOCAL_PROVINCE_SET,
  }),
  ticino: Object.freeze({
    names: namesRegExp([...TICINO_PLACE_NAMES.filter((n) => !BORDER_AMBIGUOUS.includes(n)), ...TICINO_ADJECTIVES]),
    placeNames: namesRegExp(TICINO_PLACE_NAMES.filter((n) => !BORDER_AMBIGUOUS.includes(n))),
    provinces: new Set(),
    borderAmbiguous: true,
    // canton-ti sport is positive proof (ticinoSportSubject): a club of a closed
    // list or an athlete named as Ticino's; the venue never counts.
    strictSport: true,
    adjectives: namesRegExp(TICINO_ADJECTIVES),
  }),
});

const TICINO_SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../data/ticino-municipalities.json',
);

/**
 * Ticino names that are also ordinary Italian words or other well-known
 * places. They count only after a locative in the original text, with their
 * capital letter and not followed by another capitalised word: «a Paradiso»,
 * «di Tenero», not «paradiso fiscale», «il governo vira», «a Sessa Aurunca».
 */
export const AMBIGUOUS_TICINO_NAMES = new Set([
  'paradiso', 'pura', 'quinto', 'tenero', 'contra', 'agno', 'tresa',
  'campo', 'bosco', 'lema', 'vaglio', 'taverne', 'montagnola', 'rodi', 'agra',
  'rivera', 'serravalle', 'vernate', 'muzzano', 'lumino', 'curio', 'sessa', 'manno',
  'carona', 'castione', 'lodrino', 'gudo', 'melano', 'comano', 'cadro', 'piotta',
  'contone', 'moleno', 'lamone', 'isone', 'sala', 'vira', 'quartino', 'torricella',
]);

/**
 * Names of the BFS list that alone name something else: «Monti», «Borgo»
 * count only in their full form («Locarno Monti», «Mendrisio Borgo»), and
 * «Riviera» is far more often the Ligurian or Romagnol coast than the comune,
 * whose localities (Cresciano, Iragna, Lodrino, Osogna) count by name.
 */
const GENERIC_ALONE = new Set(['monti', 'borgo', 'riviera']);

/**
 * Esportati per canton-classifier.mjs, che applica le stesse esclusioni ai
 * comuni minori di tutti i cantoni: una lista sola.
 */
export const GENERIC_ALONE_TICINO_NAMES = GENERIC_ALONE;

/** Places outside the area whose name contains a Ticino comune. */
const OUTSIDE_AREA_HOMONYMS_RE = /\b(?:castel san pietro terme|sant antonino di susa)\b/g;

let _ticino = null;

/** { plain: Set<normalized name>, ambiguous: Map<normalized, display name>, maxTokens } */
function ticinoIndex() {
  if (_ticino !== null) return _ticino;
  const plain = new Set();
  const ambiguous = new Map();
  let maxTokens = 1;
  try {
    const data = JSON.parse(readFileSync(TICINO_SOURCE, 'utf-8'));
    const names = [...(data.municipalities || []), ...(data.aliases || [])];
    for (const raw of names) {
      const base = String(raw).replace(/\s*\([^)]*\)\s*/g, ' ').trim();
      // "Arbedo-Castione", "Bosco/Gurin": the whole name and each part.
      for (const display of new Set([base, ...base.split(/[-/]/)])) {
        const norm = normalizeText(display);
        if (norm.length < 4 || GENERIC_ALONE.has(norm)) continue;
        if (AMBIGUOUS_TICINO_NAMES.has(norm)) {
          ambiguous.set(norm, display.trim());
          continue;
        }
        plain.add(norm);
        maxTokens = Math.max(maxTokens, norm.split(' ').length);
      }
    }
  } catch {
    // Missing file: only the canton and region names below still place a text.
  }
  _ticino = { plain, ambiguous, maxTokens };
  return _ticino;
}

function mentionsTicinoPlace(text, norm, area = AREAS.local) {
  const { plain, ambiguous, maxTokens } = ticinoIndex();
  const tokens = norm.replace(OUTSIDE_AREA_HOMONYMS_RE, ' ').split(' ').filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    for (let n = 1; n <= maxTokens && i + n <= tokens.length; n += 1) {
      const phrase = tokens.slice(i, i + n).join(' ');
      if (plain.has(phrase)) {
        // «Ponte Tresa» alone may be the Italian side: see BORDER_AMBIGUOUS.
        if (area.borderAmbiguous && BORDER_AMBIGUOUS.includes(phrase)) continue;
        return true;
      }
      if (n === 1 && ambiguous.has(phrase)) {
        const display = escapeRe(ambiguous.get(phrase));
        const locative = new RegExp(`(?:^|[^\\p{L}])(?:${ambiguousNameLeads()})(?:\\s+|['’]\\s*)${display}(?![\\p{L}]|\\s+\\p{Lu})`, 'u');
        if (locative.test(text)) return true;
      }
    }
  }
  return false;
}

let _ambiguousNameLeads = null;

/**
 * The words that may introduce an ambiguous Ticino name: the same
 * prepositions the event matcher reads (placesOf), so «Concerto presso
 * Tenero» places the event as «Concerto a Tenero» does, plus «comune di».
 * Either case for the first letter, so a sentence may start with them.
 */
function ambiguousNameLeads() {
  if (_ambiguousNameLeads !== null) return _ambiguousNameLeads;
  const words = [...EVENT_PREPOSITIONS, ...GENITIVE_PREPOSITIONS, 'comune di']
    .sort((a, b) => b.length - a.length)
    .map((word) => `[${word[0]}${word[0].toUpperCase()}]${escapeRe(word.slice(1)).replace(/ /g, '\\s+')}`);
  _ambiguousNameLeads = words.join('|');
  return _ambiguousNameLeads;
}

/**
 * Is the text about a place in Ticino or in the provinces of Varese, Como
 * and VCO?
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isInLocalNewsArea(text) {
  return mentionsArea(text, AREAS.local.names, AREAS.local);
}

/**
 * Is the text about a place in Ticino — and only Ticino, none of the Italian
 * provinces?
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isInTicinoNewsArea(text) {
  return mentionsArea(restrictTicinoWord(text), AREAS.ticino.names, AREAS.ticino);
}

/** A place of the area named as a place: no demonyms or adjectives. */
function mentionsAreaPlace(text, area) {
  return mentionsArea(text, area.placeNames, area);
}

function mentionsArea(text, namesRe, area) {
  if (!text || typeof text !== 'string') return false;
  let norm = normalizeText(text);
  if (area.borderAmbiguous) norm = norm.replace(ITALIAN_BORDER_HOMONYMS_RE, ' ');
  if (namesRe.test(norm)) return true;
  if (mentionsTicinoPlace(text, norm, area)) return true;
  if (area.provinces.size === 0) return false;
  return comuniMentioned(text).some((slug) => area.provinces.has(municipalityProvince(slug)));
}

/** «sul Ticino», «sulla Tresa»: the rivers, which also flow outside the area. */
const RIVER_PREPOSITIONS = new Set(['sul', 'sull', 'sulla', 'lungo']);
const AREA_RIVERS = new Set(['ticino', 'tresa', 'maggia', 'verzasca']);

/**
 * Prepositions that say where the event happens: «a Chiasso», «nel
 * Mendrisiotto», «sulla A2».
 */
const EVENT_PREPOSITIONS = new Set([
  'a', 'ad', 'in', 'tra', 'fra', 'presso',
  'al', 'allo', 'alla', 'all', 'ai', 'agli', 'alle',
  'nel', 'nello', 'nella', 'nell', 'nei', 'negli', 'nelle',
  'sul', 'sullo', 'sulla', 'sull', 'sui', 'sugli', 'sulle',
]);
/**
 * Prepositions that name a place without saying the event happens there:
 * the organiser, the owner, the origin («il Festival del Comune di Lugano a
 * Zurigo», «fuggito da Chiasso»). Such a place decides only when the sentence
 * has no place of the event.
 */
const GENITIVE_PREPOSITIONS = new Set([
  'di', 'da', 'verso',
  'del', 'dello', 'della', 'dell', 'dei', 'degli', 'delle',
  'dal', 'dallo', 'dalla', 'dall', 'dai', 'dagli', 'dalle',
]);

/**
 * Lower-case words inside a place name: «Ronco sopra Ascona», «Collina d'Oro»,
 * «Palazzo dei Congressi di Lugano».
 */
const PLACE_CONNECTORS = new Set([
  'di', 'd', 'del', 'della', 'dello', 'dell', 'dei', 'degli', 'delle', 'sopra', 'sotto',
]);

/**
 * Capitalised words after a preposition, or before a dateline colon, that are
 * not places: feast days, weekdays, institutions, section labels. A candidate
 * starting with one of them, or with a local-news stem («Hockey: …»), is
 * ignored unless the whole candidate is in the area («Municipio di Lugano»).
 */
const NOT_A_PLACE = new Set([
  'natale', 'pasqua', 'capodanno', 'ferragosto', 'carnevale', 'epifania',
  'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato', 'domenica',
  'polizia', 'procura', 'tribunale', 'corte', 'consiglio', 'gran', 'governo', 'stato',
  'confederazione', 'ministero', 'ufficio', 'dipartimento', 'municipio', 'comune',
  'parlamento', 'ospedale', 'pronto', 'rega', 'croce',
  'cronaca', 'sport', 'cultura', 'video', 'foto', 'aggiornamento', 'ultima', 'ultimora',
]);

const startsWithStem = (norm) => STEM_PARTS.some((parts) => parts.length === 1 && norm.startsWith(parts[0]));

const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const WORD_RE = /[\p{L}\p{N}]+/gu;

function sentencesOf(text) {
  return text.replace(URL_RE, ' ').split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim());
}

function tokensOf(sentence) {
  return [...sentence.matchAll(WORD_RE)].map((m) => ({
    raw: m[0],
    norm: normalizeText(m[0]),
    start: m.index,
    end: m.index + m[0].length,
    upper: /^\p{Lu}/u.test(m[0]),
  }));
}

/** Stem occurrences in a sentence: { index, team }. */
function stemHits(tokens) {
  const hits = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (LOCAL_NEWS_WORD_SET.has(tokens[i].norm)) {
      hits.push({ index: i, team: false, sport: SPORT_STEMS.has(tokens[i].norm) });
      continue;
    }
    for (const parts of STEM_PARTS) {
      if (i + parts.length > tokens.length) continue;
      const last = parts.length - 1;
      const match = parts.every((part, k) => (k === last
        ? tokens[i + k].norm.startsWith(part)
        : tokens[i + k].norm === part));
      if (match) {
        const stem = parts.join(' ');
        hits.push({ index: i, team: LOCAL_TEAM_STEMS.has(stem), sport: SPORT_STEMS.has(stem) });
        break;
      }
    }
  }
  return hits;
}

/** A phrase that is, as a whole, a place of the canton that shares no name with Italy. */
function isTicinoPlaceName(phrase) {
  const norm = normalizeText(phrase);
  if (!norm || BORDER_AMBIGUOUS.includes(norm)) return false;
  return ticinoIndex().plain.has(norm) || TICINO_REGION_NAMES.has(norm);
}

const PLACE_WORD = '[\\p{L}\'’.-]+';
/** After the name: «(TI)», «svizzera/ticinese», «lato svizzero». */
const BORDER_AFTER_QUALIFIERS = [
  // The sign is read in any capitalisation: the text reaches here title-cased («Ponte Tresa (Ti)»), lower case or as written.
  /^\s*\(\s*TI\s*\)/iu,
  /^\s+(?:svizzer[ao]|ticines[ei])(?![\p{L}])/iu,
  /^[\s,;(–-]*(?:dal\s+|sul\s+|del\s+)?lato\s+svizzero(?![\p{L}])/iu,
];
/** A Ticino comune right after the name, joined by punctuation or «di/nel/in/presso». */
const BORDER_COMUNE_AFTER_RE = new RegExp(`^\\s*(?:[,(/–-]\\s*(?:(?:nel|nella|nello|in|presso)\\s+)?|\\s+(?:di|del|della)\\s+)(${PLACE_WORD}(?:\\s+${PLACE_WORD}){0,2})`, 'u');
/** «Stabio, al valico del Gaggiolo»: the comune right before the crossing named by the border name. */
const BORDER_CROSSING_BEFORE_RE = new RegExp(`(${PLACE_WORD}(?:\\s+${PLACE_WORD}){0,2})\\s*[,(]?\\s*(?:(?:a|al|allo|presso|nel|sul)\\s+)?(?:il\\s+|lo\\s+)?(?:valico|confine|dogana)\\s+(?:di|del|dello|della|d['’])\\s*(?:il\\s+|lo\\s+)?$`, 'iu');

/** Do the first (or last) one to three words of `words` name a place of the canton? */
function startsWithTicinoPlace(words) {
  const list = words.split(/\s+/u).map((w) => w.replace(/[).,;:]+$/u, '')).filter(Boolean);
  for (let n = Math.min(3, list.length); n >= 1; n -= 1) {
    if (isTicinoPlaceName(list.slice(0, n).join(' '))) return true;
  }
  return false;
}
function endsWithTicinoPlace(words) {
  const list = words.split(/\s+/u).map((w) => w.replace(/^[(,]+/u, '')).filter(Boolean);
  for (let n = Math.min(3, list.length); n >= 1; n -= 1) {
    if (isTicinoPlaceName(list.slice(list.length - n).join(' '))) return true;
  }
  return false;
}

/**
 * A border name shared with Italy (Gaggiolo, Ponte Tresa…) is Ticino only when a
 * CLOSED sign ties it to the canton right next to the name: «(TI)», «Ponte Tresa
 * svizzera», «lato svizzero», «valico di Gaggiolo verso il Ticino», or the name of
 * a Ticino comune adjacent to it («Gaggiolo, nel Mendrisiotto», «Stabio, al
 * valico del Gaggiolo»). Another Ticino place elsewhere in the sentence does NOT
 * qualify it («Incidente a Gaggiolo e rissa a Lugano»).
 *
 * @param {string} sentence
 * @param {number} nameStart
 * @param {number} nameEnd
 */
function borderNameQualified(sentence, nameStart, nameEnd) {
  const before = sentence.slice(0, nameStart);
  const after = sentence.slice(nameEnd);
  if (BORDER_AFTER_QUALIFIERS.some((re) => re.test(after))) return true;
  if (/lato\s+svizzero\s+(?:di|del|della|dello|d['’])\s*$/iu.test(before)) return true;
  if (/valico\s+(?:di|del|della|dello|d['’])\s*(?:il\s+|lo\s+)?$/iu.test(before)
    && /^[\s,]*(?:verso|per)\s+(?:il\s+)?ticino(?![\p{L}])/iu.test(after)) return true;
  const next = BORDER_COMUNE_AFTER_RE.exec(after);
  if (next && startsWithTicinoPlace(next[1])) return true;
  const crossing = BORDER_CROSSING_BEFORE_RE.exec(before);
  if (crossing && endsWithTicinoPlace(crossing[1])) return true;
  return false;
}

/**
 * The text one canton-ti decision reads: the parts (headline, URL, lead) one per
 * line, so each sits in its own sentence for `isTicinoLocalNews`. Admission, the
 * pre-spend off-topic filter and the final gate all build their input with this
 * function and so judge the same text: a headline without the club plus a lead
 * that names it is read the same way at all three points.
 *
 * @param {...(string|undefined|null)} parts
 * @returns {string}
 */
export function joinNewsParts(...parts) {
  return parts.filter((part) => typeof part === 'string' && part.trim()).join('\n');
}

const BORDER_AMBIGUOUS_TOKENS = BORDER_AMBIGUOUS.map((name) => name.split(' '));

/**
 * «Ticino» inside an Italian toponym or the river, for the text of canton-ti:
 * - the closed list `ITALIAN_TICINO_COMUNI` (Lombardy and Piedmont comuni whose
 *   own name holds the word): only an ACCELERATOR, the pattern below covers by
 *   construction the comuni that are not listed too;
 * - the pattern «<Parola maiuscola> [sopra|sul|al|sotto] Ticino» (Marano Ticino,
 *   Carbonara al Ticino…), unless the capitalised word is itself a place of the
 *   canton or a word that qualifies the canton («Canton Ticino», «Radio Ticino»);
 * - the river, decided on the CONTEXT of the clause (`riverTicinoMasks`), not on a
 *   list of forms: «piena del Ticino a Pavia», «secca del Ticino, a Sesto Calende».
 * Only the match is blanked, the rest of the sentence is read as it is.
 */
const NOT_A_TOPONYM_HEAD = new Set([
  'canton', 'cantone', 'kanton', 'cantons', 'regione', 'repubblica', 'stato', 'radio', 'corriere',
  'svizzera', 'tv', 'tele', 'ente', 'turismo', 'ufficio', 'governo', 'consiglio', 'polizia', 'ospedale',
  'il', 'lo', 'la', 'le', 'i', 'gli', 'un', 'una', 'uno', 'l', 'per', 'con', 'su', 'e', 'ed', 'o', 'ma', 'dopo', 'oggi', 'ieri',
  'rockets', 'hc', 'fc', 'ac', 'sav', 'sam', 'fiume', 'nord', 'sud', 'est', 'ovest', 'basso', 'alto',
]);
const ITALIAN_TICINO_TOPONYM_LIST_RE = new RegExp(`(?<![\\p{L}])(?:${ITALIAN_TICINO_COMUNI.map((name) => name.replace(/ /g, '[\\s-]+')).join('|')})(?![\\p{L}])`, 'giu');
const ITALIAN_TICINO_TOPONYM_PATTERN_RE = /(?<![\p{L}])(\p{Lu}[\p{L}'’]+(?:\s+(?:[Ss]opra|[Ss]ul|[Aa]l|[Ss]otto))?)\s+([Tt][Ii][Cc][Ii][Nn][Oo])(?![\p{L}])/gu;

/**
 * THE case rule of the restriction: a segment written ALL IN CAPITALS (or nearly:
 * 80% of its letters) is read in its Title Case form, in the SAME place where the
 * masks are decided, so every rule that holds for «Cassinetta sul Ticino» holds
 * for «CASSINETTA SUL TICINO» too. The articles, prepositions and conjunctions
 * stay lower case, the other words get a capital. Offsets are kept (a word whose
 * lower case has another length is left as it is). Segments that are not shouted
 * are returned untouched.
 */
const LOWERCASE_FUNCTION_WORDS = new Set([
  'a', 'ad', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'il', 'lo', 'la', 'le', 'i', 'gli', 'l', 'un', 'una', 'uno',
  'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'd', 'da', 'dal', 'dallo', 'dalla', 'dai', 'dagli', 'dalle',
  'in', 'nel', 'nello', 'nella', 'nei', 'nelle', 'su', 'sul', 'sullo', 'sulla', 'sui', 'sugli', 'sulle', 'per', 'con',
  'tra', 'fra', 'e', 'ed', 'o', 'ma', 'se', 'che', 'sopra', 'sotto', 'dopo', 'prima', 'contro', 'vs', 'presso', 'verso',
]);
const SHOUTED_SHARE = 0.8;
const SHOUTED_MIN_LETTERS = 6;
function isShouted(segment) {
  const letters = segment.match(/\p{L}/gu) ?? [];
  if (letters.length < SHOUTED_MIN_LETTERS) return false;
  return letters.filter((c) => /\p{Lu}/u.test(c)).length / letters.length >= SHOUTED_SHARE;
}
function titleCaseWords(segment) {
  return segment.replace(/\p{L}+/gu, (word) => {
    const lower = word.toLowerCase();
    if (lower.length !== word.length) return word;
    if (LOWERCASE_FUNCTION_WORDS.has(normalizeText(lower))) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  });
}
/** @param {string} plain text with the URLs already blanked */
function caseNormalized(plain) {
  let out = '';
  let from = 0;
  const push = (segment) => { out += isShouted(segment) ? titleCaseWords(segment) : segment; };
  for (const sep of plain.matchAll(/(?<=[.!?;])\s+|\n+/g)) {
    push(plain.slice(from, sep.index));
    out += sep[0];
    from = sep.index + sep[0].length;
  }
  push(plain.slice(from));
  return out;
}
/**
 * «Ticino» the RIVER, decided on the CONTEXT of its clause, never on a list of
 * forms. It is the river when
 *  (1) it follows an article or an articulated preposition (il, al, nel, sul, dal,
 *      del, «lungo il», «sul fiume») and, within a few words, the clause names a
 *      water noun of a closed list (fiume, piena, acque, argini, alveo, livello,
 *      portata, sponda, ponte, esondazione, secca, magra, diga, golena, navigli,
 *      parco…); or
 *  (2) the clause names a place of the Italian basin (Pavia, Vigevano, Sesto
 *      Calende, Turbigo, Abbiategrasso, Bereguardo, Boffalora, Cuggiono, Oleggio,
 *      Novara, Lombardia, Piemonte) and no place of the canton, unless the clause
 *      speaks of the canton as an institution (cantone, governo, Consiglio di
 *      Stato, Gran Consiglio, frontalieri…): «Il Ticino e la Lombardia firmano
 *      l'accordo sui frontalieri» is the canton. The same protection holds for
 *      the branch (1): «Il governo del Ticino presenta un piano per la piena».
 * The river counts as the canton ONLY if the same clause also names a place of
 * the canton (Bellinzona, Locarno, Biasca, Magadino, Ascona, Riviera, Leventina,
 * Piano di Magadino, Gordola, Tenero, Giubiasco and any other comune of the
 * index): then the place anchors the story, and the word is left as it is.
 * A clause is a sentence, so a comma does not split it.
 */
const RIVER_WATER_NOUNS = new Set([
  'fiume', 'piena', 'piene', 'acque', 'acqua', 'argine', 'argini', 'alveo', 'livello', 'portata', 'sponda', 'sponde',
  'ponte', 'esondazione', 'esondazioni', 'secca', 'magra', 'diga', 'golena', 'golene', 'naviglio', 'navigli', 'parco',
  'valle', 'riva', 'greto',
]);
const RIVER_ARTICLES = new Set(['il', 'lo', 'al', 'allo', 'nel', 'nello', 'sul', 'sullo', 'dal', 'dallo', 'del', 'dello', 'fiume']);
const RIVER_WINDOW = 6;
const ITALIAN_BASIN_PLACES = [
  'pavia', 'vigevano', 'sesto calende', 'turbigo', 'abbiategrasso', 'bereguardo', 'boffalora', 'cuggiono', 'oleggio',
  'novara', 'lombardia', 'piemonte',
];
const ITALIAN_BASIN_RE = namesRegExp(ITALIAN_BASIN_PLACES);
const TICINO_CANTON_PLACES_RE = namesRegExp([
  'bellinzona', 'locarno', 'biasca', 'magadino', 'ascona', 'riviera', 'leventina', 'piano di magadino', 'gordola',
  'tenero', 'giubiasco',
]);
/**
 * The clause speaks of the canton as an institution: the word is the canton, not the river.
 * A DEMONYM (ticinese, ticinesi) is NOT an institution: it proves nothing about which «Ticino»
 * the clause names («Piena del Ticino a Pavia, allerta per i ticinesi» is the river).
 */
/**
 * «governo» and «Consiglio di Stato» are generic words (the Italian government, the Italian Consiglio di Stato):
 * anywhere in the clause they prove nothing about WHICH «Ticino» a water reading names. For the river reading
 * (article + water noun) they protect only the occurrence they are attached to: «governo del Ticino»,
 * «Governo Ticino», «Consiglio di Stato del Ticino». The other words of the list stay clause-wide: they are
 * cantonal by themselves (cantone, Gran Consiglio, frontalieri).
 */
const GENERIC_INSTITUTION_RE = /\b(?:governo|consiglio di stato)\b/;
const INSTITUTION_LINK_WORDS = new Set(['del', 'dello', 'della', 'di', 'il', 'lo', 'la', 'dei', 'canton', 'cantone']);
function institutionAttachedTo(tokens, i) {
  let j = i - 1;
  for (let skipped = 0; j >= 0 && skipped < 2 && INSTITUTION_LINK_WORDS.has(tokens[j].norm); skipped += 1) j -= 1;
  if (j < 0) return false;
  if (tokens[j].norm === 'governo') return true;
  return tokens[j].norm === 'stato' && tokens[j - 1]?.norm === 'di' && tokens[j - 2]?.norm === 'consiglio';
}
const STRONG_INSTITUTION_RE = /\b(?:cantone|canton|cantonale|cantonali|gran consiglio|frontalier\w*)\b/;

function riverTicinoMasks(plain) {
  const masks = [];
  let from = 0;
  const bounds = [];
  for (const sep of plain.matchAll(/(?<=[.!?;])\s+|\n+/g)) {
    bounds.push([from, sep.index]);
    from = sep.index + sep[0].length;
  }
  bounds.push([from, plain.length]);
  for (const [start, end] of bounds) {
    const clause = plain.slice(start, end);
    const tokens = tokensOf(clause);
    const ticini = tokens.map((t, i) => (t.upper && t.norm === 'ticino' ? i : -1)).filter((i) => i >= 0);
    if (ticini.length === 0) continue;
    const norm = normalizeText(clause);
    // The institutional protection is read ONCE, before any masking, and holds for EVERY
    // branch: a clause that speaks of the canton as an institution never loses «Ticino»
    // («Il governo del Ticino presenta un piano per la piena»).
    // Cantonal words (cantone, Gran Consiglio, frontalieri) protect the whole clause; the generic
    // «governo» / «Consiglio di Stato» protect it only where they are not contradicted by a water reading
    // (see `institutionAttachedTo`).
    if (STRONG_INSTITUTION_RE.test(norm)) continue;
    const genericInstitution = GENERIC_INSTITUTION_RE.test(norm);
    const withoutTicino = tokens.map((t) => (t.norm === 'ticino' ? ' '.repeat(t.raw.length) : t.raw)).join(' ');
    const hasCantonPlace = TICINO_CANTON_PLACES_RE.test(normalizeText(withoutTicino))
      || mentionsAreaPlace(withoutTicino, AREAS.ticino);
    if (hasCantonPlace) continue;
    const basin = ITALIAN_BASIN_RE.test(norm);
    for (const i of ticini) {
      const articled = RIVER_ARTICLES.has(tokens[i - 1]?.norm);
      let water = false;
      for (let k = Math.max(0, i - RIVER_WINDOW); k <= Math.min(tokens.length - 1, i + RIVER_WINDOW); k += 1) {
        if (!RIVER_WATER_NOUNS.has(tokens[k].norm)) continue;
        // «a livello nazionale» and «Ponte Tresa» are not the water.
        if (tokens[k].norm === 'livello' && tokens[k - 1]?.norm === 'a') continue;
        if (tokens[k].norm === 'ponte' && tokens[k + 1]?.upper) continue;
        water = true;
        break;
      }
      // River reading: protected only by an institution attached to THIS «Ticino». Basin reading (no water
      // noun): a generic institution anywhere in the clause still protects, as before.
      const riverReading = articled && water;
      if (riverReading ? !institutionAttachedTo(tokens, i) : (basin && !genericInstitution)) {
        masks.push([start + tokens[i].start, start + tokens[i].end]);
      }
    }
  }
  return masks;
}

function italianTicinoToponymMasks(plain) {
  const masks = [];
  for (const m of plain.matchAll(ITALIAN_TICINO_TOPONYM_LIST_RE)) masks.push([m.index, m.index + m[0].length]);
  for (const m of plain.matchAll(ITALIAN_TICINO_TOPONYM_PATTERN_RE)) {
    const head = normalizeText(m[1].split(/\s+/u)[0]);
    // A capitalised function word at the start of a sentence («Nel Ticino», «Il Ticino») is no toponym.
    if (NOT_A_TOPONYM_HEAD.has(head) || EVENT_PREPOSITIONS.has(head) || GENITIVE_PREPOSITIONS.has(head)
      || isTicinoPlaceName(m[1])) continue;
    const at = m.index + m[0].length - m[2].length;
    masks.push([at, at + m[2].length]);
  }
  masks.push(...riverTicinoMasks(plain));
  return masks;
}

function unqualifiedBorderNameMasks(plain) {
  const masks = [];
  let from = 0;
  const bounds = [];
  // Same boundaries as sentencesOf, with the offsets kept.
  for (const sep of plain.matchAll(/(?<=[.!?;])\s+|\n+/g)) {
    bounds.push([from, sep.index]);
    from = sep.index + sep[0].length;
  }
  bounds.push([from, plain.length]);
  for (const [start, end] of bounds) {
    const sentence = plain.slice(start, end);
    if (!sentence.trim()) continue;
    const tokens = tokensOf(sentence);
    for (let i = 0; i < tokens.length; i += 1) {
      for (const name of BORDER_AMBIGUOUS_TOKENS) {
        if (!name.every((word, k) => tokens[i + k]?.norm === word)) continue;
        const last = tokens[i + name.length - 1];
        if (!borderNameQualified(sentence, tokens[i].start, last.end)) {
          masks.push([start + tokens[i].start, start + last.end]);
        }
      }
    }
  }
  return masks;
}

/**
 * The part of the restriction that the local-news matcher does not do by itself:
 * «Ticino» inside an Italian toponym or the river. Offsets are kept.
 *
 * @param {string} text
 * @returns {string}
 */
function restrictTicinoWord(text) {
  if (!text || typeof text !== 'string') return text;
  const plain = caseNormalized(text.replace(URL_RE, (url) => ' '.repeat(url.length)));
  return blankMasks(text, italianTicinoToponymMasks(plain));
}

function blankMasks(text, masks) {
  let result = text;
  for (const [a, b] of masks.sort((x, y) => y[0] - x[0])) result = result.slice(0, a) + ' '.repeat(b - a) + result.slice(b);
  return result;
}

/**
 * THE text restriction of canton-ti, one pass: blanks what the canton matcher
 * must not read as Ticino — «Ticino» inside an Italian toponym or the river
 * (Marano Ticino, fiume Ticino) and every border name shared with Italy
 * (Gaggiolo, Ponte Tresa…) that carries no CLOSED sign (`borderNameQualified`).
 * Every point that decides whether a story is Ticino's (admission, anchor, source
 * evidence, practical impact, final gate) reads THIS text, never the raw one.
 * Offsets are kept; URLs and the rest of the text are left as they are.
 *
 * @param {string} text
 * @returns {string}
 */
export function restrictTextToTicino(text) {
  if (!text || typeof text !== 'string') return text;
  const plain = caseNormalized(text.replace(URL_RE, (url) => ' '.repeat(url.length)));
  const masks = [...italianTicinoToponymMasks(plain), ...unqualifiedBorderNameMasks(plain)];
  return masks.length === 0 ? text : blankMasks(text, masks);
}

/**
 * Places a sentence introduces: after a preposition, or as a dateline at its
 * start. Each is { index, inArea, event, start, end } — inArea false for a
 * place outside the area, event false for a genitive place (organiser, owner,
 * origin), start/end the characters of the preposition and the name; words
 * that are plainly not places are dropped.
 */
function placesOf(sentence, tokens, area) {
  const places = [];
  const gap = (a, b) => sentence.slice(tokens[a].end, tokens[b].start);
  for (let j = 0; j < tokens.length; j += 1) {
    if (!tokens[j].upper) continue;
    const preposition = j > 0 ? tokens[j - 1].norm : '';
    const afterPreposition = j > 0
      && (EVENT_PREPOSITIONS.has(preposition) || GENITIVE_PREPOSITIONS.has(preposition))
      && /^[\s'’]+$/.test(gap(j - 1, j));
    let k = j;
    while (k + 1 < tokens.length) {
      if (/^[\s'’-]+$/.test(gap(k, k + 1)) && tokens[k + 1].upper) {
        k += 1;
      } else if (k + 2 < tokens.length
        && /^[\s'’]+$/.test(gap(k, k + 1)) && PLACE_CONNECTORS.has(tokens[k + 1].norm)
        && /^[\s'’]+$/.test(gap(k + 1, k + 2)) && tokens[k + 2].upper) {
        k += 2;
      } else {
        break;
      }
    }
    const dateline = j === 0 && /^\s*[,:–—-]/.test(sentence.slice(tokens[k].end));
    const river = afterPreposition && j === k
      && RIVER_PREPOSITIONS.has(tokens[j - 1].norm) && AREA_RIVERS.has(tokens[j].norm);
    if ((afterPreposition || dateline) && !river) {
      const name = sentence.slice(tokens[j].start, tokens[k].end);
      const lead = afterPreposition ? preposition : 'a';
      // A dateline («Lugano, rapina…») says where the event happened.
      const event = !afterPreposition || EVENT_PREPOSITIONS.has(preposition);
      const span = { start: afterPreposition ? tokens[j - 1].start : tokens[j].start, end: tokens[k].end };
      // A name shared with an Italian place (Gaggiolo, Ponte Tresa…) is in the
      // area only when the rest of the sentence anchors it to Ticino.
      let inArea = mentionsArea(`${lead} ${name}`, area.names, area);
      if (!inArea && area.borderAmbiguous && BORDER_AMBIGUOUS_RE.test(normalizeText(name))
        && !ITALIAN_BORDER_HOMONYMS_RE.test(normalizeText(name))) {
        inArea = borderNameQualified(sentence, tokens[j].start, tokens[k].end);
      }
      ITALIAN_BORDER_HOMONYMS_RE.lastIndex = 0;
      if (inArea) {
        places.push({ index: j, inArea: true, event, ...span });
      } else if (!/\d/.test(tokens[j].raw)
        && !(tokens[j].raw === tokens[j].raw.toUpperCase() && tokens[j].raw.length <= 5)
        && !NOT_A_PLACE.has(tokens[j].norm)
        && !startsWithStem(tokens[j].norm)) {
        places.push({ index: j, inArea: false, event, ...span });
      }
      j = k;
    }
    // A capitalised run that is not a place («Concerto di Tenero») does not
    // swallow the words after it: «di Tenero» is read on its own.
  }
  return places;
}

/**
 * Nouns a demonym can qualify without naming the athlete or the club: the
 * crowd and the others around the event («tifosi ticinesi»).
 */
const NOT_THE_ATHLETE = new Set([
  'tifosi', 'tifoso', 'pubblico', 'spettatori', 'spettatore', 'sostenitori', 'supporter',
  'appassionati', 'folla', 'ultras', 'curva', 'organizzatori', 'organizzatore', 'autorita',
  'giornalisti', 'stampa', 'sponsor', 'cittadini', 'media', 'televisione', 'radio',
]);

/**
 * Ticino sport is POSITIVE PROOF, never the venue and never the crowd. A sport
 * sentence of canton-ti is Ticino's only when its SUBJECT is a club of a CLOSED
 * list, or an athlete named as Ticino's: «<Nome Cognome> ticinese|del Ticino» or
 * «il/la ticinese <Nome>», adjacent. Where the match is played does not count
 * («Novara batte Monza a Lugano» is not Ticino sport), and neither does a
 * demonym of the crowd («molti ticinesi tra il pubblico»).
 */
// normalizeText tokens. A club named with its prefix or its full name counts on its own.
const TICINO_CLUBS = [
  ['hc', 'lugano'], ['fc', 'lugano'], ['lugano', 'tigers'], ['hc', 'ambri', 'piotta'], ['ambri', 'piotta'],
  ['hc', 'ambri'], ['ac', 'bellinzona'], ['fc', 'chiasso'], ['fc', 'locarno'], ['fc', 'mendrisio'],
  ['sav', 'vacallo'], ['sam', 'massagno'], ['hc', 'ticino', 'rockets'], ['ticino', 'rockets'],
];
/** Clubs also named with the bare town and an article («il Lugano», «l'Ambri»), next to a sport word. */
const TICINO_CLUB_TOWNS = new Set(['lugano', 'ambri', 'bellinzona', 'chiasso', 'locarno']);
const CLUB_ARTICLES = new Set(['il', 'lo', 'l', 'del', 'dello', 'dell', 'dal', 'dallo', 'dall', 'col']);
const NOT_A_CLUB_AFTER = new Set(['film', 'festival', 'jazz', 'open', 'masters']);

/**
 * A club or an athlete counts as the SUBJECT of a sport sentence only if it
 * PARTICIPATES in the event: a mention is not enough («il pubblico dell'HC
 * Lugano celebra la vittoria del Novara» is the crowd of a club, not its match).
 * It participates when at least one of these holds, read on the mention's span:
 *  (a) it is subject or object of a match verb of a CLOSED list within 3 words;
 *  (b) it is in a score or a challenge: «HC Lugano–Zurigo 3-2», «Lugano-Ambrì»,
 *      «contro l'HC Lugano», «HC Lugano vs …»;
 *  (c) it is a genitive after an outcome noun (vittoria, sconfitta, successo,
 *      pareggio, rimonta, eliminazione, promozione, retrocessione, titolo).
 * A genitive after the crowd or the place (pubblico, tifosi, sostenitori,
 * stadio, pista, arena…) never counts, whatever else surrounds it.
 */
/**
 * The verbs of OUTCOME of a match, a closed list complete by lemma and inflected:
 * battere, sconfiggere, superare, travolgere, piegare, regolare, espugnare,
 * eliminare, pareggiare, perdere, cedere, vincere, impattare, rimontare,
 * dominare, schiantare, liquidare (present, imperfect, future, remote past,
 * participle, infinitive; the accents are folded by normalizeText). It is the
 * only list: the structure «Squadra VERBO Squadra» of `isSportEvent` and the
 * participation of a club or an athlete (`participates`) both read it.
 */
const OUTCOME_VERB_FORMS = [
  'batt(?:e|ono|ere|uto|uta|uti|ute|eva|evano|era|eranno|erono)',
  'vinc(?:e|ono|ere|eva|evano|era|eranno)', 'vins(?:e|ero)', 'vint[oaie]',
  'perd(?:e|ono|ere|eva|evano|era|eranno)', 'pers(?:e|ero)', 'pers[oaie]',
  'pareggi(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'super(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'sconfigg(?:e|ono|ere|eva|evano|era|eranno)', 'sconfiss(?:e|ero)', 'sconfitt[oaie]',
  'espugn(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'travolg(?:e|ono|ere|eva|evano|era|eranno)', 'travols(?:e|ero)', 'travolt[oaie]',
  'rimont(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'elimin(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'ced(?:e|ono|ere|eva|evano|era|eranno|ette|ettero)',
  'pieg(?:a|ano|are|ato|ata|ati|ate|ava|avano|hera|heranno)',
  'regol(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'impatt(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'domin(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'schiant(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
  'liquid(?:a|ano|are|ato|ata|ati|ate|ava|avano|era|eranno)',
];
const OUTCOME_VERB_RE = new RegExp(`^(?:${OUTCOME_VERB_FORMS.join('|')})$`);
/** The outcome verbs plus the verbs that say a club takes part without saying who won. */
const MATCH_VERB_RE = new RegExp(`^(?:${[
  ...OUTCOME_VERB_FORMS,
  'conquist(?:a|ano|are|ato|ata)', 'affront(?:a|ano|are|ato|ata)', 'sfid(?:a|ano|are|ato|ata)',
  'ospit(?:a|ano|are|ato|ata)', 'ricev(?:e|ono|ere|uto|uta)', 'incontr(?:a|ano|are|ato|ata)',
].join('|')})$`);
const MATCH_VERB_WINDOW = 3;
const OUTCOME_NOUNS = new Set([
  'vittoria', 'vittorie', 'sconfitta', 'sconfitte', 'successo', 'successi', 'pareggio', 'pareggi',
  'rimonta', 'eliminazione', 'promozione', 'retrocessione', 'titolo', 'titoli',
]);
/** The crowd and the place of the match: a genitive after them is not the participant. */
const CROWD_OR_PLACE_NOUNS = new Set([...NOT_THE_ATHLETE, 'stadio', 'pista', 'arena', 'palazzetto', 'palaghiaccio', 'campo', 'tribuna', 'tribune']);
const GENITIVE_WORDS = new Set(['di', 'del', 'dello', 'della', 'dell', 'dei', 'degli', 'delle', 'd']);
const ARTICLE_WORDS = new Set(['il', 'lo', 'la', 'l', 'i', 'gli', 'le', 'un', 'una', 'uno']);
/** Between the verb and the second side: «sconfitto dal Novara», «pareggia con il Monza», «cede al Monza». */
const BY_WORDS = new Set(['da', 'dal', 'dallo', 'dalla', 'dall', 'dai', 'dagli', 'dalle', 'con', 'contro', 'su', 'a', 'al', 'allo', 'alla']);
const PASSIVE_AUXILIARIES = new Set(['e', 'stato', 'stata', 'stati', 'state', 'viene', 'vengono', 'venne', 'sono', 'era', 'erano', 'sara', 'saranno']);
const SPORT_STRONG_NOUNS = new Set([
  'partita', 'partite', 'match', 'derby', 'azzurri', 'calciatore', 'calciatori', 'calciatrice', 'campionato', 'campionati', 'playoff', 'playout', 'gol', 'torneo', 'tornei', 'scudetto',
]);
const SPORT_WEAK_NOUNS = new Set(['gara', 'gare', 'rete', 'reti', 'set', 'finale', 'turno']);
const SPORT_DISCIPLINES = new Set([
  'calcio', 'hockey', 'basket', 'pallacanestro', 'pallavolo', 'volley', 'tennis', 'ciclismo', 'nuoto', 'rugby',
  'atletica', 'ginnastica', 'sci', 'golf', 'pugilato', 'boxe', 'motogp', 'pallamano', 'unihockey', 'floorball',
  'scherma', 'judo', 'triathlon', 'nla', 'nlb', 'league', 'champions', 'coppa', 'superlega',
]);
const SPORT_POLICY_ACTOR_RE = /\b(?:canton|cantone|consiglio di stato|gran consiglio|consiglio comunale|consiglio nazionale|consiglio degli stati|consiglio federale|governo|municipio|dipartimento|comune|parlamento)\b/;
/** Outcome verbs that are also common nouns: next to a score they prove nothing. */
const NOUN_LIKE_OUTCOME_VERBS = new Set(['regola', 'regolano', 'piega', 'piegano']);
/** Words that make a score a result without being a sport noun by themselves. */
const SCORE_CLUE_CONTEXT_WORDS = new Set(['squadra', 'squadre', 'classifica', 'giocatore', 'giocatori', 'portiere', 'attaccante', 'difensore', 'trasferta', 'rigori', 'allenatore', 'tifosi']);
const CHALLENGE_WORDS = new Set(['contro', 'vs', 'versus']);
const SCORE_RE = /(?<![\d:.\/-])(\d{1,2})\s*([-–:])\s*(\d{1,2})(?![\d:.\/-])/gu;
/** A range of hours, dates, pages or prices is not a score. */
const NOT_A_SCORE_BEFORE = new Set(['dalle', 'dal', 'alle', 'ore', 'tra', 'fra', 'da', 'pagina', 'pagine', 'anni', 'pag', 'orario']);
const NOT_A_SCORE_AFTER = new Set([
  'ore', 'anni', 'euro', 'franchi', 'chf', 'fr', 'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre', 'persone', 'posti', 'minuti', 'km', 'metri',
]);
/**
 * A score, «3-1», «2–0», «4:2» (a colon only with single digits: «10:30» is a time).
 * Ranges of hours, dates, pages, ages and prices are not scores.
 *
 * @param {string} sentence
 * @returns {boolean}
 */
function hasScore(sentence) {
  for (const m of sentence.matchAll(SCORE_RE)) {
    if (m[2] === ':' && (m[1].length > 1 || m[3].length > 1)) continue;
    const before = normalizeText(sentence.slice(0, m.index)).split(' ').filter(Boolean).pop();
    const after = normalizeText(sentence.slice(m.index + m[0].length)).split(' ').filter(Boolean)[0];
    if (NOT_A_SCORE_BEFORE.has(before) || NOT_A_SCORE_AFTER.has(after)) continue;
    return true;
  }
  return false;
}
const DASH_GAP_RE = /^\s*[–—|-]\s*$/u;

const CLUB_PREFIXES = new Set(['hc', 'fc', 'ac', 'sc', 'sav', 'sam', 'bc']);

/**
 * (d) The mention is the GRAMMATICAL SUBJECT of its clause: at the start of the
 * sentence or of the clause (after a comma or a semicolon), after at most a
 * discipline or dateline prefix («Hockey:», «Sport a Lugano:») and an article,
 * and followed right away (one adverb at most in between) by a finite verb.
 * «Il Lugano chiude la stagione al terzo posto» is Ticino sport without a match
 * verb. A genitive after the crowd or the place never gets here (checked first)
 * and a place complement («a Lugano», «alla Cornèr Arena») is not at the start of
 * a clause. The finite verb is read by form (closed auxiliaries, or the endings
 * of the present, imperfect, future and remote past), not by a dictionary.
 */
const FINITE_AUXILIARIES = new Set([
  'ha', 'hanno', 'e', 'sono', 'era', 'erano', 'sara', 'saranno', 'avra', 'avranno', 'puo', 'possono',
  'deve', 'devono', 'vuole', 'vogliono', 'sta', 'stanno', 'fa', 'fanno', 'va', 'vanno', 'viene', 'vengono',
  'resta', 'restano', 'torna', 'tornano', 'ritorna', 'ritornano',
]);
const NOT_A_FINITE_VERB = new Set([
  'di', 'del', 'dello', 'della', 'dell', 'dei', 'degli', 'delle', 'da', 'dal', 'dallo', 'dalla', 'dai',
  'a', 'ad', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'in', 'nel', 'nello', 'nella', 'nei', 'nelle',
  'su', 'sul', 'sullo', 'sulla', 'per', 'con', 'tra', 'fra', 'contro', 'come', 'che', 'ma', 'ed', 'o', 'se',
  'questa', 'questo', 'quella', 'quello', 'stessa', 'stesso', 'ogni', 'tutta', 'tutto', 'altra', 'altro',
  'femminile', 'maschile', 'giovanile', 'ticinese', 'svizzera', 'svizzero',
]);
const FINITE_VERB_ENDING_RE = /^[a-z]{3,}(?:a|e|ano|ono|isce|iscono)$/u;
const ADVERB_WORDS = new Set(['gia', 'ora', 'anche', 'non', 'ancora', 'poi', 'subito', 'cosi', 'sempre', 'ufficialmente', 'finalmente']);
/** Words that make a sentence about a team even without a sport stem. */
const SPORT_CONTEXT_WORDS = new Set([
  'stagione', 'classifica', 'playoff', 'playout', 'squadra', 'giocatore', 'giocatori', 'portiere', 'attaccante',
  'difensore', 'trasferta', 'rigori', 'punti', 'allenatore', 'presidente', 'societa', 'ingaggia', 'ingaggio',
]);

function isFiniteVerbToken(token) {
  if (!token || token.upper) return false;
  const word = token.norm;
  if (FINITE_AUXILIARIES.has(word)) return true;
  if (word.length < 4 || NOT_A_FINITE_VERB.has(word) || ARTICLE_WORDS.has(word)) return false;
  // Participles, infinitives and common adjective endings are not finite. Endings in -o/-i (nouns,
  // and the remote past once the accent is folded) are left out on purpose: a false negative.
  if (/(?:are|ere|ire|ale|ile|ese|ante|ente|mente)$/u.test(word)) return false;
  return FINITE_VERB_ENDING_RE.test(word);
}

function isClauseSubject(start, end, tokens, sentence, { bare }) {
  const first = ARTICLE_WORDS.has(tokens[start - 1]?.norm) ? start - 1 : start;
  const i = first - 1;
  let atClauseStart = i < 0;
  if (!atClauseStart) {
    const gap = sentence.slice(tokens[i].end, tokens[first].start);
    if (/[,;]/u.test(gap)) atClauseStart = true;
    // «Hockey:», «Serie A:», «Sport a Lugano:»: a short prefix up to a colon at the start.
    else if (/:/u.test(gap) && i <= 2) atClauseStart = true;
  }
  if (!atClauseStart) return false;
  let j = end + 1;
  if (tokens[j] && (ADVERB_WORDS.has(tokens[j].norm) || /mente$/u.test(tokens[j].norm))) j += 1;
  if (!isFiniteVerbToken(tokens[j])) return false;
  // A bare town with an article («il Lugano») is also the city, the festival or the council:
  // it is the club only in a sentence that talks about a team.
  if (bare) {
    const sportContext = stemHits(tokens).length > 0 || tokens.some((t) => SPORT_CONTEXT_WORDS.has(t.norm));
    if (!sportContext) return false;
  }
  return true;
}

/**
 * A mention that sits right next to a score (nothing but spaces, or one article or
 * preposition, between them) is one of its two sides: «FC Lugano 2-1 sul Basilea».
 */
function nextToScore(sentence, from, to) {
  for (const m of sentence.matchAll(SCORE_RE)) {
    if (m[2] === ':' && (m[1].length > 1 || m[3].length > 1)) continue;
    const end = m.index + m[0].length;
    const gapAfter = sentence.slice(to, m.index);
    const gapBefore = sentence.slice(end, from);
    if (to <= m.index && /^\s*$/u.test(gapAfter)) return true;
    if (from >= end && /^\s*(?:(?:il|lo|la|l'|l’|al|allo|sul|sullo|con|contro|vs)\s+)?$/iu.test(gapBefore)) return true;
  }
  return false;
}

/**
 * Where a club or an athlete and a match verb are the same clause and the same predicate. The
 * link holds only if (1) NO clause break lies between the mention and the verb — a colon, a
 * semicolon, a comma, a dash or the end of the sentence: «HC Lugano protesta: Novara batte
 * Monza» — and (2) what lies between them is only what a verb phrase carries: articles,
 * auxiliaries, adverbs, the negation, the preposition of the complement («sconfitto dal
 * Lugano», «pareggia con il Lugano»), or the other names of a COORDINATED subject («HC Lugano
 * e Novara battono Monza»). Any other word starts another phrase and the verb is not the
 * mention's.
 */
const CLAUSE_BREAK_RE = /[:;,–—|.!?]|\s-\s/u;
const VERB_PHRASE_FILLERS = new Set([...ARTICLE_WORDS, ...BY_WORDS, ...ADVERB_WORDS, ...FINITE_AUXILIARIES, ...PASSIVE_AUXILIARIES, 'ha', 'hanno', 'si', 'non', 'ai', 'agli']);
const COORDINATORS = new Set(['e', 'ed']);
function matchVerbAttaches(tokens, sentence, span, verb) {
  const [from, to] = verb < span.start ? [verb, span.start] : [span.end, verb];
  if (CLAUSE_BREAK_RE.test(sentence.slice(tokens[from].end, tokens[to].start))) return false;
  const between = tokens.slice(from + 1, to);
  const coordinated = between.some((t) => COORDINATORS.has(t.norm));
  return between.every((t) => VERB_PHRASE_FILLERS.has(t.norm) || /mente$/u.test(t.norm) || (coordinated && t.upper));
}

function participates(span, tokens, sentence) {
  // A club named with its prefix is one mention: «i sostenitori dell'HC Ambrì-Piotta».
  const start = CLUB_PREFIXES.has(tokens[span.start - 1]?.norm) ? span.start - 1 : span.start;
  const { end } = span;
  // The word before the mention, past articles and the genitive preposition.
  let p = start - 1;
  let genitive = false;
  while (p >= 0 && (ARTICLE_WORDS.has(tokens[p].norm) || GENITIVE_WORDS.has(tokens[p].norm))) {
    if (GENITIVE_WORDS.has(tokens[p].norm)) genitive = true;
    p -= 1;
  }
  if (genitive && p >= 0) {
    if (CROWD_OR_PLACE_NOUNS.has(tokens[p].norm)) return false;
    if (OUTCOME_NOUNS.has(tokens[p].norm)) return true; // (c)
  }
  // (a) a match verb within 3 words of the mention, before or after it, that the mention is the
  // subject or the complement of (`matchVerbAttaches`), never one that only sits near it.
  for (let k = Math.max(0, start - MATCH_VERB_WINDOW); k <= Math.min(tokens.length - 1, end + MATCH_VERB_WINDOW); k += 1) {
    if (k >= start && k <= end) continue;
    if (MATCH_VERB_RE.test(tokens[k].norm) && matchVerbAttaches(tokens, sentence, { start, end }, k)) return true;
  }
  // (b) a challenge word right before or after, or a name joined by a dash.
  if (p >= 0 && CHALLENGE_WORDS.has(tokens[p].norm)) return true;
  if (CHALLENGE_WORDS.has(tokens[end + 1]?.norm)) return true;
  const before = tokens[start - 1];
  const after = tokens[end + 1];
  if (after?.upper && DASH_GAP_RE.test(sentence.slice(tokens[end].end, after.start))) return true;
  if (before?.upper && DASH_GAP_RE.test(sentence.slice(before.end, tokens[start].start))) return true;
  // (b') a side of a score: «FC Lugano 2-1 sul Basilea», «Ambrì 3-1».
  if (nextToScore(sentence, tokens[start].start, tokens[end].end)) return true;
  // (d) the grammatical subject of its clause — unless ANOTHER clause of the sentence carries the
  // match («HC Lugano protesta: Novara batte Monza»): then the subject of «protesta» is not a side.
  return isClauseSubject(start, end, tokens, sentence, { bare: Boolean(span.bare) })
    && !matchSchemaInOtherClause(sentence, tokens[start].start);
}

/**
 * The clauses of a sentence as [start, end) offsets, cut on `: ; , – — |` and « - ». ONE boundary
 * for every reader that asks «same clause?» (`matchVerbAttaches`, `matchSchemaInOtherClause`,
 * `ticinoSentenceLocalProof`).
 */
function clauseSpans(sentence) {
  let from = 0;
  const spans = [];
  for (const cut of sentence.matchAll(/[:;,–—|]|\s-\s/gu)) {
    spans.push([from, cut.index]);
    from = cut.index + cut[0].length;
  }
  spans.push([from, sentence.length]);
  return spans;
}

/**
 * Does a clause of the sentence OTHER than the one holding the offset carry a match of its own —
 * a score or a «Nome verbo-di-esito Nome» schema?
 */
function matchSchemaInOtherClause(sentence, offset) {
  const spans = clauseSpans(sentence);
  if (spans.length === 1) return false;
  return spans.some(([a, b]) => {
    if (offset >= a && offset <= b) return false;
    const term = sportEventTerm(sentence.slice(a, b));
    return term !== null && (term === 'punteggio' || OUTCOME_VERB_RE.test(term));
  });
}

/**
 * THE proof of locality of ONE sentence that the gate reads as sport, decided PER CLAUSE.
 *  - No clause tells a match («Incidente a Lugano dopo la partita Novara-Monza»): the plain local
 *    reading, `isTicinoLocalNews`.
 *  - Some clause tells a match: a club or an athlete of Ticino takes part in it
 *    (`ticinoSportParticipation`), OR another clause, which tells no match and is no sport of its
 *    own («HC Lugano protesta» is a club, not cronaca), is Ticino news on its own («Incidente a Lugano, mentre Novara batte Monza»: the match is only context).
 * A local event in the SAME clause as the foreign match («Novara batte Monza a Lugano dopo un
 * incidente a Lugano») is not autonomous: there the incident cannot vouch for the match.
 *
 * @param {string} sentence raw text of one sentence
 * @returns {boolean}
 */
export function ticinoSentenceLocalProof(sentence) {
  const clauses = clauseSpans(sentence).map(([a, b]) => sentence.slice(a, b));
  const tells = clauses.map((clause) => tellsMatch(clause));
  if (!tells.some(Boolean)) return isTicinoLocalNews(sentence);
  return ticinoSportParticipation(sentence)
    || clauses.some((clause, i) => !tells[i] && sportEventTerm(clause) === null && isTicinoLocalNews(clause));
}

function ticinoSportSubject(tokens, area, sentence = '') {
  const subject = { club: false, bareClub: false, athlete: false };
  const norm = tokens.map((t) => t.norm);
  const score = hasScore(sentence);
  const dashJoinedUpper = (i) => (tokens[i + 1]?.upper && DASH_GAP_RE.test(sentence.slice(tokens[i].end, tokens[i + 1].start)))
    || (tokens[i - 1]?.upper && DASH_GAP_RE.test(sentence.slice(tokens[i - 1].end, tokens[i].start)));
  for (let i = 0; i < tokens.length; i += 1) {
    for (const club of TICINO_CLUBS) {
      if (club.every((word, k) => norm[i + k] === word)
        // «ad Ambrì Piotta» is a venue: a place preposition before a club that is also a village.
        && !(club.length === 2 && club[0] === 'ambri' && EVENT_PREPOSITIONS.has(norm[i - 1]))
        && participates({ start: i, end: i + club.length - 1 }, tokens, sentence)) subject.club = true;
    }
    if (TICINO_CLUB_TOWNS.has(norm[i]) && tokens[i].upper) {
      const articled = CLUB_ARTICLES.has(norm[i - 1]) && !NOT_A_CLUB_AFTER.has(norm[i + 1]);
      const span = { start: i, end: norm[i] === 'ambri' && norm[i + 1] === 'piotta' ? i + 1 : i };
      if (articled && participates({ ...span, bare: true }, tokens, sentence)) subject.bareClub = true;
      // «Lugano-Ambrì»: two club towns joined by a dash, or a town and a name with a score.
      const otherTown = (j) => tokens[j]?.upper && TICINO_CLUB_TOWNS.has(norm[j]);
      if (dashJoinedUpper(i) && (score || otherTown(i + 1) || otherTown(i - 1))) subject.bareClub = true;
    }
    if (norm[i] === 'ambri' && tokens[i].upper && !EVENT_PREPOSITIONS.has(norm[i - 1])
      && participates({ start: i, end: norm[i + 1] === 'piotta' ? i + 1 : i, bare: true }, tokens, sentence)) subject.bareClub = true;
    if (!area.adjectives.test(norm[i]) && !(norm[i] === 'ticino' && norm[i - 1] === 'del')) continue;
    // «Lara Rossi ticinese», «Lara Rossi del Ticino»: a full name right before.
    const nameEnd = norm[i] === 'ticino' ? i - 1 : i;
    if (nameEnd >= 2 && tokens[nameEnd - 1].upper && tokens[nameEnd - 2].upper
      && !NOT_THE_ATHLETE.has(norm[nameEnd - 1])
      && participates({ start: nameEnd - 2, end: i }, tokens, sentence)) subject.athlete = true;
    // «il ticinese Rossi», «la ticinese Lara Rossi»: the name right after.
    if (norm[i] !== 'ticino' && tokens[i + 1]?.upper && !NOT_THE_ATHLETE.has(norm[i - 1])) {
      const last = tokens[i + 2]?.upper && /^[\s]+$/.test(sentence.slice(tokens[i + 1].end, tokens[i + 2].start)) ? i + 2 : i + 1;
      if (participates({ start: i, end: last }, tokens, sentence)) subject.athlete = true;
    }
  }
  return subject;
}

/**
 * THE recognition of sport, one for every gate (admission, scan filter, final
 * gate). It reads the STRUCTURE of the text, not a single verb:
 *  (a) a score («3-1», «2–0»);
 *  (b) the pattern «Squadra/Città VERBO-DI-ESITO Squadra/Città», the verbs being
 *      the closed list `OUTCOME_VERB_FORMS` («Novara sconfigge Monza», «Ambrì
 *      travolge il Lugano»);
 *  (c) a sport noun (partita, match, derby, campionato, playoff, gol, torneo;
 *      gara, rete, set, finale, turno only next to a word of team sport or a
 *      challenge «tra X e Y» / «contro»: a «gara d'appalto» or a «rete elettrica»
 *      is not sport);
 *  (d) the name of a league or a discipline.
 * It says WHAT the sentence is, never WHERE: the venue («a Lugano», «alla
 * Cornèr Arena») is not participation, and a sport sentence is Ticino's only
 * through `subjectParticipates`. Returns the reason, or null.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function sportEventTerm(text) {
  if (!text || typeof text !== 'string') return null;
  for (const sentence of sentencesOf(text)) {
    const tokens = tokensOf(sentence);
    const norm = tokens.map((t) => t.norm);
    // A discipline named in a story about the canton as an institution («il Canton Ticino aiuta
    // la boxe», «il Gran Consiglio vota il credito per l'hockey») is policy, not an event.
    const institutional = SPORT_POLICY_ACTOR_RE.test(norm.join(' '));
    // A political or administrative signal in the sentence («voto», «preventivo», «Municipio»…)
    // blocks every STRUCTURAL schema (score, «Nome verbo Nome»): only an independent clue stays.
    const political = hasPoliticalSignal(sentence);
    const term = sentenceSportTerm(sentence, tokens, norm, institutional, political);
    // A score is sport only together with ANOTHER sport clue of the SAME sentence: a team or a
    // club, a discipline, a sport noun, a league, a verb of outcome. «Il Gran Consiglio approva
    // 3-1 la mozione» is a vote, «Il Lugano vince 3-1» is a match.
    if (hasScore(sentence) && (term || (!institutional && !political && hasScoreClue(tokens, norm, sentence)))) return 'punteggio';
    if (term) return term;
  }
  return null;
}

/**
 * The political or administrative words of a sentence: a vote, a budget, an
 * election, an institution. They block every structural schema of sport, which
 * would otherwise read «Lugano batte Zurigo ai voti sul preventivo» as a match.
 */
const POLITICAL_SIGNAL_RE = /(?<![a-z])(?:vot[oi]|votazion\w*|preventiv\w*|consuntiv\w*|elezion\w*|elettor\w*|ballottaggio|urne|scrutinio|gran consiglio|municipio|consiglio comunale|consiglio di stato|consiglio nazionale|consiglio federale|consiglio degli stati|iniziativ[ae]|referendum|mozion\w*|legislativ\w*|parlament\w*|governo|credito|messaggio municipale)(?![a-z])/;

/** @param {string} sentence @returns {boolean} */
export function hasPoliticalSignal(sentence) {
  return POLITICAL_SIGNAL_RE.test(normalizeText(String(sentence ?? '')));
}

/** Clubs and club towns of the leagues the sources cover, named without the canton's own: a side that is one of them is a club. */
const KNOWN_CLUB_NAMES = new Set([
  'novara', 'monza', 'varese', 'como', 'trieste', 'verbania', 'domodossola', 'juventus', 'inter', 'milan', 'napoli',
  'lazio', 'atalanta', 'torino', 'basilea', 'servette', 'sion', 'thun', 'winterthur', 'davos', 'kloten', 'bienne',
  'friburgo', 'langnau', 'rapperswil', 'ginevra-servette',
]);

/**
 * A club named as a club, independent of the schema «Nome verbo Nome»: a club of
 * the canton, a club prefix (FC, HC, AC, SC…) before a name, a club town of the
 * canton with its article («il Lugano»), a club of the known leagues on a side.
 */
function hasClubClue(tokens, norm, sides) {
  for (let i = 0; i < tokens.length; i += 1) {
    if (CLUB_PREFIXES.has(norm[i]) && tokens[i + 1]?.upper) return true;
    if (TICINO_CLUBS.some((club) => club.every((word, k) => norm[i + k] === word))) return true;
    if (tokens[i].upper && TICINO_CLUB_TOWNS.has(norm[i]) && CLUB_ARTICLES.has(norm[i - 1]) && !NOT_A_CLUB_AFTER.has(norm[i + 1])) return true;
  }
  return sides.some((i) => tokens[i]?.upper && KNOWN_CLUB_NAMES.has(norm[i]));
}

/** The clues, other than the sport nouns, that make a score a result: club, team, outcome verb, «Lugano-Ambrì». */
function hasScoreClue(tokens, norm, sentence) {
  for (let i = 0; i < tokens.length; i += 1) {
    // An outcome verb is itself a schema: next to a score it counts only with a club named as a club
    // («Novara vince 3-1»), never with two names that are not («La Giunta batte l'Opposizione 3-1»).
    if (OUTCOME_VERB_RE.test(norm[i]) && !NOUN_LIKE_OUTCOME_VERBS.has(norm[i])
      && tokens.some((t, k) => t.upper && KNOWN_CLUB_NAMES.has(norm[k]))) return true;
    if (SCORE_CLUE_CONTEXT_WORDS.has(norm[i])) return true;
    if (CLUB_PREFIXES.has(norm[i]) && tokens[i + 1]?.upper) return true;
    if (TICINO_CLUBS.some((club) => club.every((word, k) => norm[i + k] === word))) return true;
    if (tokens[i].upper && TICINO_CLUB_TOWNS.has(norm[i]) && CLUB_ARTICLES.has(norm[i - 1])) return true;
    // «Novara-Monza 3-1»: two names joined by a dash next to the score.
    if (tokens[i].upper && tokens[i + 1]?.upper && DASH_GAP_RE.test(sentence.slice(tokens[i].end, tokens[i + 1].start))) return true;
  }
  return false;
}

/**
 * The sport reading of ONE sentence, score apart (see `sportEventTerm`). The schema
 * «Nome VERBO-DI-ESITO Nome» is NEVER enough by itself: it counts only if the
 * sentence carries no political signal AND an independent clue (a discipline, a
 * sport noun, a league, a club named as a club). The independent clues count on
 * their own.
 */
function sentenceSportTerm(sentence, tokens, norm, institutional, political = false) {
  const { schema, sides } = outcomeSchema(tokens);
  const independent = independentSportTerm(tokens, norm, institutional);
  if (schema && !political && (independent || hasClubClue(tokens, norm, sides))) return schema;
  return independent;
}

/** The first «Nome verbo-di-esito Nome» of a sentence: the verb and the token indexes of the two sides. */
function outcomeSchema(tokens) {
  let schema = null;
  const sides = [];
  for (let k = 1; k < tokens.length && !schema; k += 1) {
    if (!OUTCOME_VERB_RE.test(tokens[k].norm)) continue;
    // «Il Basilea è stato sconfitto dal Novara»: the passive auxiliaries are skipped.
    let l = k - 1;
    while (l > 0 && PASSIVE_AUXILIARIES.has(tokens[l].norm)) l -= 1;
    if (!tokens[l].upper) continue;
    let r = k + 1;
    while (r < tokens.length && r <= k + 3 && (ARTICLE_WORDS.has(tokens[r].norm) || BY_WORDS.has(tokens[r].norm))) r += 1;
    if (tokens[r]?.upper) {
      schema = tokens[k].norm;
      sides.push(l, r);
    }
  }
  return { schema, sides };
}

/** The sport terms that stand on their own: sport nouns, a league, a discipline, a sport stem. */
function independentSportTerm(tokens, norm, institutional) {
  const challenge = norm.includes('contro') || norm.some((w, i) => w === 'tra' && tokens[i + 1]?.upper
    && norm.slice(i + 2, i + 6).some((x, j) => x === 'e' && tokens[i + 3 + j]?.upper));
  const context = challenge || norm.some((w) => SPORT_CONTEXT_WORDS.has(w));
  for (let i = 0; i < tokens.length; i += 1) {
    const word = norm[i];
    if (SPORT_STRONG_NOUNS.has(word) && !(word.startsWith('partit') && norm[i + 1] === 'iva')) return word;
    if (word === 'play' && (norm[i + 1] === 'off' || norm[i + 1] === 'out')) return `play ${norm[i + 1]}`;
    if (OUTCOME_NOUNS.has(word) && ['contro', 'su'].includes(norm[i + 1]) && tokens[i + 2]?.upper) return `${word} ${norm[i + 1]}`;
    if (word === 'nazionale' && norm[i + 1] === 'italiana') return 'nazionale italiana';
    if ((word === 'giro' && norm[i + 1] === 'd' && norm[i + 2] === 'italia') || (word === 'tour' && norm[i + 1] === 'de' && norm[i + 2] === 'france')
      || (word === 'formula' && norm[i + 1] === '1')) return word;
    if (SPORT_WEAK_NOUNS.has(word) && context) return word;
    if (SPORT_DISCIPLINES.has(word) && !institutional) return word;
    if (word === 'serie' && /^[abc]$/u.test(norm[i + 1] ?? '') && tokens[i + 1]?.upper) return 'serie';
  }
  if (!institutional && stemHits(tokens).some((hit) => hit.sport || hit.team)) return 'sport';
  return null;
}

/**
 * The sentences a gate reads one by one: the title is cut on `. ! ? ;`, the lead on
 * the same marks and on the separators « – » and « - » (a score «3 - 1» between
 * digits is not a separator). Sport and the proof of participation of a club or of
 * an athlete are always read on the SAME sentence, never on title and lead together.
 *
 * @param {string} title @param {string} [lead]
 * @returns {{text: string, from: 'title'|'lead'}[]}
 */
export function newsSentences(title, lead = '') {
  const out = [];
  for (const text of sentencesOf(String(title ?? ''))) out.push({ text, from: 'title' });
  for (const part of sentencesOf(String(lead ?? ''))) {
    for (const text of splitOnSeparators(part)) {
      if (text.trim()) out.push({ text, from: 'lead' });
    }
  }
  return out;
}

const SEPARATOR_RE = /\s+[–—|-]\s+/gu;
/** The capitalised word right before and right after a separator: the two names of a matchup. */
const LAST_WORD_RE = /([\p{L}\p{N}]+)[^\p{L}\p{N}]*$/u;
const FIRST_WORD_RE = /^[^\p{L}\p{N}]*([\p{L}\p{N}]+)/u;

/**
 * Cuts a sentence of the lead on the separators « – », « — », « - » and « | ». A
 * separator does NOT cut where it joins the two sides of a match: «Lugano – Ambrì
 * 3-1», «FC Lugano – Como 1-1», «Novara | Monza» with a sport context. That means
 * both words next to it are names (a capital) AND the sentence is a match: it has
 * a score, a club of the canton or of the known leagues on a side, or any sport
 * reading of its own. A score «3 - 1» between digits is never a separator, and a
 * clause after the dash («Incidente a Lugano – la polizia cerca testimoni») cuts as before.
 *
 * @param {string} part one sentence of the lead
 * @returns {string[]}
 */
function splitOnSeparators(part) {
  const cuts = [];
  for (const m of part.matchAll(SEPARATOR_RE)) {
    const before = part.slice(0, m.index);
    const after = part.slice(m.index + m[0].length);
    // A score «3 - 1»: digits on both sides.
    if (/\d$/u.test(before) && /^\d/u.test(after)) continue;
    const left = LAST_WORD_RE.exec(before)?.[1];
    const right = FIRST_WORD_RE.exec(after)?.[1];
    if (left && right && /^\p{Lu}/u.test(left) && /^\p{Lu}/u.test(right) && isMatchup(part, normalizeText(left), normalizeText(right))) continue;
    cuts.push([m.index, m.index + m[0].length]);
  }
  if (cuts.length === 0) return [part];
  const pieces = [];
  let from = 0;
  for (const [a, b] of cuts) {
    pieces.push(part.slice(from, a));
    from = b;
  }
  pieces.push(part.slice(from));
  return pieces;
}

/** Are the two names around a dash the sides of a match, in a sentence that reads as sport? */
function isMatchup(sentence, left, right) {
  if (hasScore(sentence)) return true;
  const isClub = (word) => TICINO_CLUB_TOWNS.has(word) || KNOWN_CLUB_NAMES.has(word) || CLUB_PREFIXES.has(word);
  if (isClub(left) || isClub(right)) return true;
  return sportEventTerm(sentence) !== null;
}

/** @param {string} text @returns {boolean} */
export function isSportEvent(text) {
  return sportEventTerm(text) !== null;
}

/**
 * THE predicate of participation: does the subject read in a sentence
 * (`ticinoSportSubject`) include a Ticino club, a Ticino club named bare («il
 * Lugano») or a Ticino athlete? Club, bare club and athlete are treated the same
 * in EVERY branch that reads the subject.
 *
 * @param {{club?: boolean, bareClub?: boolean, athlete?: boolean}|null|undefined} subject
 * @returns {boolean}
 */
export function subjectParticipates(subject) {
  return Boolean(subject && (subject.club || subject.bareClub || subject.athlete));
}

/**
 * The sentence of a SHOUTED segment (all in capitals) read the way it would be written: lower
 * case, with a capital only on the NAMES the matcher knows (places of the canton and of the
 * basin, clubs, the canton). It is the sentence-case twin of `titleCaseWords`, for the readers
 * that tell a name from a verb by its capital (`isFiniteVerbToken`, the clause subject, the
 * ambiguous names of Ticino). The reading of a shouted sentence is the better of the two forms.
 */
let _knownNameWords = null;
function knownNameWords() {
  if (_knownNameWords !== null) return _knownNameWords;
  const { plain, ambiguous } = ticinoIndex();
  const words = new Set();
  const add = (phrase) => {
    for (const word of normalizeText(phrase).split(' ')) {
      if (word.length > 1 && !LOWERCASE_FUNCTION_WORDS.has(word)) words.add(word);
    }
  };
  for (const name of plain) add(name);
  for (const name of ambiguous.keys()) add(name);
  for (const club of TICINO_CLUBS) add(club.join(' '));
  for (const name of [...TICINO_CLUB_TOWNS, ...KNOWN_CLUB_NAMES, ...TICINO_REGION_NAMES, ...BORDER_AMBIGUOUS, ...ITALIAN_BASIN_PLACES]) add(name);
  words.add('ticino');
  _knownNameWords = words;
  return words;
}
function sentenceCaseView(sentence) {
  const names = knownNameWords();
  let first = true;
  return sentence.replace(/\p{L}+/gu, (word) => {
    const lower = word.toLowerCase();
    const isFirst = first;
    first = false;
    if (lower.length !== word.length) return word;
    if (names.has(normalizeText(lower)) || (isFirst && !LOWERCASE_FUNCTION_WORDS.has(normalizeText(lower)))) {
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    }
    return lower;
  });
}

/** Stem occurrences whose event is placed in the area. */
function localStemHits(text, area = AREAS.local) {
  if (!text || typeof text !== 'string') return 0;
  let count = 0;
  for (const sentence of sentencesOf(text)) {
    count += isShouted(sentence)
      ? Math.max(sentenceStemHits(sentence, area), sentenceStemHits(sentenceCaseView(sentence), area))
      : sentenceStemHits(sentence, area);
  }
  return count;
}

/**
 * THE proof of participation of a sentence: a club or an athlete of Ticino that takes part in
 * the event. It is read ONCE, whatever else the sentence holds (an accident, a place, a culture
 * word), and it is void when the only sport in the sentence is a STRUCTURAL schema next to a
 * political signal («Il Lugano batte lo Zurigo ai voti sul preventivo»).
 */
function sentenceParticipation(subject, sentence) {
  return subjectParticipates(subject)
    && (!hasPoliticalSignal(sentence) || sportEventTerm(sentence) !== null);
}

/**
 * Does a sentence TELL a match as its own event — a «Nome verbo-di-esito Nome» schema that
 * `sportEventTerm` accepts as sport («Novara batte Monza») or a validated score («Novara-Monza 3-1») —
 * rather than name a sport word as the occasion of another event («Incidente a Lugano dopo la partita Novara-Monza»)?
 * The reading is the same as the one of `sportEventTerm`: no schema next to a political signal.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function tellsMatch(text) {
  if (!text || typeof text !== 'string') return false;
  for (const sentence of sentencesOf(text)) {
    // A validated score describes a match on its own, even without an outcome verb.
    if (sportEventTerm(sentence) === 'punteggio') return true;
    const tokens = tokensOf(sentence);
    const { schema, sides } = outcomeSchema(tokens);
    if (!schema || hasPoliticalSignal(sentence)) continue;
    const norm = tokens.map((t) => t.norm);
    const institutional = SPORT_POLICY_ACTOR_RE.test(norm.join(' '));
    if (independentSportTerm(tokens, norm, institutional) || hasClubClue(tokens, norm, sides)) return true;
  }
  return false;
}

/**
 * Does a text DESCRIBE a match — name the sides — rather than only hint at sport («Derby a Lugano»,
 * «Vittoria al fotofinish»)? It does when a sentence tells it with a «Nome verbo-di-esito Nome»
 * schema, carries a score that `sportEventTerm` reads as sport («Novara-Monza 3-1»), or sets two
 * names against each other («Novara contro Monza», «Novara vs Monza»). A title that describes a
 * match is judged on THAT match; only one that does not may be completed by the lead.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function describesMatch(text) {
  if (!text || typeof text !== 'string') return false;
  for (const sentence of sentencesOf(text)) {
    if (tellsMatch(sentence) || sportEventTerm(sentence) === 'punteggio') return true;
    const tokens = tokensOf(sentence);
    for (let i = 1; i < tokens.length - 1; i += 1) {
      if (!CHALLENGE_WORDS.has(tokens[i].norm)) continue;
      // «Novara contro Monza», «Novara vs il Monza»: a name before and a name after, an article apart at most.
      let r = i + 1;
      while (r < tokens.length - 1 && ARTICLE_WORDS.has(tokens[r].norm)) r += 1;
      if (tokens[i - 1].upper && tokens[r].upper) return true;
    }
  }
  return false;
}

/**
 * The ONE proof of locality of a MATCH sentence of canton-ti: a club or an athlete of Ticino
 * takes part in it (`participates`). A local event of another kind in the same sentence — «Novara
 * batte Monza a Lugano dopo un incidente a Lugano» — is never the proof: the incident is Ticino's,
 * the match is not. Reads the raw text through the restriction of the canton, like
 * `isTicinoLocalNews`, and a shouted sentence in the better of its two readings.
 *
 * @param {string} text raw text, one or more sentences
 * @returns {boolean}
 */
export function ticinoSportParticipation(text) {
  if (!text || typeof text !== 'string') return false;
  const read = (sentence) => sentenceParticipation(ticinoSportSubject(tokensOf(sentence), AREAS.ticino, sentence), sentence);
  return sentencesOf(restrictTicinoWord(text)).some((sentence) => (isShouted(sentence)
    ? read(sentence) || read(sentenceCaseView(sentence))
    : read(sentence)));
}

/** Stem occurrences of ONE sentence whose event is placed in the area. */
function sentenceStemHits(sentence, area) {
  let count = 0;
  const tokens = tokensOf(sentence);
  const hits = stemHits(tokens);
  // canton-ti sport: the subject of the match decides, never the venue.
  const subject = area.strictSport ? ticinoSportSubject(tokens, area, sentence) : null;
  const participation = sentenceParticipation(subject, sentence);
  if (hits.length === 0) {
    // A club of the closed list that PARTICIPATES is itself a sport word («L'AC Bellinzona
    // batte il Chiasso», «L'Ambrì affronta il Davos»).
    if (participation) count += 1;
    return count;
  }
  const countedBefore = count;
  const places = placesOf(sentence, tokens, area);
  // The club's place, not the venue's: a place named as where the match is
  // played («a Lugano», a dateline) is blanked out before looking, so
  // «il Basilea batte lo Young Boys a Lugano» is not Ticino sport while
  // «il Lugano pareggia a Basilea» is.
  let venueless = sentence;
  for (const place of places) {
    if (place.event) venueless = venueless.slice(0, place.start) + ' '.repeat(place.end - place.start) + venueless.slice(place.end);
  }
  const clubPlace = mentionsAreaPlace(venueless, area);
  for (const hit of hits) {
    if (hit.team) {
      if (!subject || subjectParticipates(subject)) count += 1;
      continue;
    }
    if (subject && hit.sport) {
      if (subjectParticipates(subject)) count += 1;
      continue;
    }
    if (hit.sport) {
      // The venue alone is not enough: the club is in the area («il Lugano pareggia a Basilea»).
      if (clubPlace) count += 1;
      continue;
    }
    if (places.length === 0) continue;
    // The place of the event decides; a genitive place only when the
    // sentence names no place of the event.
    const eventPlaces = places.filter((place) => place.event);
    const candidates = eventPlaces.length > 0 ? eventPlaces : places;
    let nearest = candidates[0];
    for (const place of candidates) {
      if (Math.abs(place.index - hit.index) < Math.abs(nearest.index - hit.index)) nearest = place;
    }
    if (nearest.inArea) count += 1;
  }
  // A hit of another kind in the sentence («…dopo un incidente») never hides the participation
  // of a club or an athlete of Ticino: it counts once if nothing else counted for the sentence.
  if (participation && count === countedBefore) count += 1;
  return count;
}

/**
 * Does the text read like cronaca, a road accident, sport or culture? Kind
 * only, anywhere in the text: use isLocalNews for the kind in the area.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasLocalNewsSignal(text) {
  if (!text || typeof text !== 'string') return false;
  return LOCAL_NEWS_RE.test(normalizeText(text.replace(URL_RE, ' ')));
}

/**
 * Local news the frontaliere section admits: in at least one sentence, the
 * kind of news and a place in the area that belong to the same event.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isLocalNews(text) {
  return localStemHits(text) > 0;
}

/**
 * How many local-news stems describe an event in the area — the count the
 * admission lexicon adds to its own.
 *
 * @param {string} text
 * @returns {number}
 */
export function countLocalNewsHits(text) {
  return localStemHits(text);
}

/**
 * The same reading as `isLocalNews`, for Ticino alone: in at least one
 * sentence, the kind of news and a place of the canton that belong to the same
 * event. «Incidente a Como» is not Ticino news here; it is for the frontaliere
 * section.
 *
 * The invariant lives HERE, not in the callers: the text is read through the
 * restriction of canton-ti INSIDE the predicate (`restrictTicinoWord`: «Ticino»
 * in an Italian toponym or the river), on every text field it receives. A caller
 * passes the raw text and cannot forget the restriction; it must never pass text
 * it has already restricted. The border names shared with Italy (Gaggiolo, Ponte
 * Tresa…) are NOT blanked here: the matcher reads them itself, as a place that
 * anchors nothing without a closed sign, so another place of the sentence does
 * not become the place of that event (blanking them would let it).
 *
 * @param {string} text raw text
 * @returns {boolean}
 */
export function isTicinoLocalNews(text) {
  return localStemHits(restrictTicinoWord(text), AREAS.ticino) > 0;
}

/**
 * How many local-news stems describe an event in Ticino: the count of
 * `countLocalNewsHits` with the area narrowed to the canton.
 *
 * @param {string} text
 * @returns {number}
 */
export function countTicinoLocalNewsHits(text) {
  return localStemHits(restrictTicinoWord(text), AREAS.ticino);
}

/**
 * The cantonal sections that publish local news (cronaca, sport, culture and
 * events of Ticino) without the practical-impact condition of the other
 * cantons. Owner decision of 2026-12-05: Ticino only, as the frontaliere
 * section has done since 2026-09-25. Any other canton keeps D6/D12 as before.
 */
export const TICINO_LOCAL_NEWS_SECTIONS = Object.freeze(['canton-ti']);

/** @param {string} section */
export function isTicinoLocalNewsSection(section) {
  return TICINO_LOCAL_NEWS_SECTIONS.includes(section);
}
