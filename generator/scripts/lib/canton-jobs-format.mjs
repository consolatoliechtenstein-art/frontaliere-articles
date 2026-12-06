/**
 * canton-jobs-format.mjs — formato 1 del pilota «formati ricorrenti sui nostri
 * dati» (05/12/2026): «Nuovi annunci di lavoro nel cantone», dietro la manopola
 * `CANTON_JOBS_FORMAT_SECTIONS` (Remote Config, default vuoto = spento).
 *
 * ## Cosa fa
 *
 * Per le sole sezioni cantonali in lista, SENZA una notizia utilizzabile nel run
 * (come `canton-nonnews.mjs`: le notizie hanno sempre la precedenza e il budget
 * giornaliero lo applica a monte `scripts/ci/canton-generation-admit.mjs`),
 * costruisce dal dataset degli annunci del sito un articolo con l'elenco dei
 * lavori comparsi di recente nel cantone. Il testo lo scrive la pipeline
 * ordinaria (stessi gate di fact-check, traduzione, qualita' e dedup): qui si
 * prepara solo il SOURCE CONTENT, che e' il dataset, e si verifica l'articolo
 * prodotto contro quel dataset (`verifyJobsFormatArticle`).
 *
 * ## Dati
 *
 * Il confine sito-corpus e' HTTP. Si legge lo shard per cantone
 * `https://cdn.frontaliereticino.ch/data/jobs-by-canton/<CHIAVE>-it.json`
 * (300 KB - 1,5 MB, emesso da `localeJobsSplitPlugin`) e il suo
 * `manifest.json` (`byCanton`: rifiuta un set troncato) invece del
 * `jobs-it-index.json` da 41 MB, che contiene tutti i cantoni. Lo
 * User-Agent e' quello descrittivo di `rewire-fetch.mjs`: la produzione
 * risponde 403 allo UA di Node.
 *
 * ## Regole (PILOTA.md)
 *
 *   - «nuovo» = `firstSeenAt` nella finestra (ultime 48 ore, accorciata
 *     all'ultima pubblicazione dello stesso formato nella sezione, cosi' due
 *     giorni di fila non elencano gli stessi annunci). `datePosted` non si usa;
 *   - le agenzie di collocamento sono escluse (`isAgencyEmployer`, elenco
 *     ricavato dai datori dei dati: vedi `AGENCY_*`);
 *   - si pubblica solo con almeno `JOBS_FORMAT_MIN_NEW` (12) annunci nuovi non
 *     di agenzia, altrimenti l'esito dichiarato e' `below-threshold`;
 *   - l'elenco ha 8-15 offerte, ciascuna con comune, datore e link all'annuncio
 *     sul sito; le landing di professione e cantone si citano solo se esistono
 *     in `generator/data/body-link-destinations.json`;
 *   - la professione si ricava dal titolo con `matchProfessionTitle` (il campo
 *     `sector` e' inutilizzabile nel 56% dei casi);
 *   - MAI stipendi: `salaryMin/Max` non entrano nel contenuto (nel dataset sono
 *     stime) e l'articolo con un importo in valuta e' rifiutato;
 *   - nessuna cifra inventata: ogni numero dell'articolo deve comparire nel
 *     SOURCE CONTENT;
 *   - anti-template: il titolo ha tre varianti legate al dato e lo scheletro
 *     (Jaccard 0,6, quello di `canton-nonnews.mjs`) non puo' assomigliare a un
 *     articolo recente di un ALTRO cantone.
 *
 * Solo builtin Node e moduli puri del corpus: niente rete a import-time, la
 * lettura arriva come argomento. Vedi generator/tests/canton-jobs-format.test.mjs.
 */
import { createHash } from 'node:crypto';

import '../../../host/cantonSectionsBootstrap.mjs';

import { CANTON_DISPLAY_NAMES as CANTON_DISPLAY_NAMES_I18N } from '../../../engine/shared/cantonDisplayNames.mjs';
import { cantonCodeOfSection, createBodyLinkMatcher, destinationPaths, loadBodyLinkDestinations } from './body-link-destinations.mjs';
import { findTemplateClone } from './canton-nonnews.mjs';
import { CANTON_DISPLAY_NAMES, parseEnabledCantonSections } from './canton-section-profile.mjs';
import { matchProfessionTitle, taxonomyEntry } from './profession-taxonomy.mjs';
import { getRewireUrl } from './rewire-fetch.mjs';
import { newsUrlKey, readLedgerEntry } from './source-url-ledger.mjs';

export const CANTON_JOBS_FORMAT_ENV = 'CANTON_JOBS_FORMAT_SECTIONS';

/** Etichetta del pool nel RUN_REPORT e `source` del contesto di generazione. */
export const CANTON_JOBS_FORMAT_ID = 'canton-jobs';

/** Annunci nuovi non di agenzia sotto i quali il formato non si pubblica. */
export const JOBS_FORMAT_MIN_NEW = 12;

/** Finestra di «nuovo» sul `firstSeenAt`: ultime 48 ore (PILOTA.md: 24-48). */
export const JOBS_FORMAT_WINDOW_HOURS = 48;

/** Motivo nel run report del rifiuto dal guard sull'articolo finale. */
export const JOBS_FORMAT_POST_REPAIR_REASON = 'jobs-format-post-repair';

export const JOBS_FORMAT_LIST_MIN = 8;
export const JOBS_FORMAT_LIST_MAX = 15;

/** Tetti dell'elenco: un datore o un comune non lo riempiono da soli. */
export const JOBS_FORMAT_MAX_PER_EMPLOYER = 2;
export const JOBS_FORMAT_MAX_PER_COMUNE = 4;

/** Confronto professioni: ultimi 7 giorni contro i 7 precedenti. */
export const JOBS_FORMAT_TREND_DAYS = 7;

/** Soglie dei segnali variabili (sotto, il segnale non si dichiara). */
export const JOBS_FORMAT_DOMINANT_MIN_JOBS = 4;
export const JOBS_FORMAT_DOMINANT_MIN_SHARE = 0.25;
export const JOBS_FORMAT_TREND_MIN_JOBS = 3;
export const JOBS_FORMAT_LEADER_MIN_JOBS = 3;

export const JOBS_FORMAT_CDN_BASE = 'https://cdn.frontaliereticino.ch/data';
export const JOBS_FORMAT_SITE_BASE = 'https://frontaliereticino.ch';
export const JOBS_FORMAT_MAX_ATTEMPTS = 2;

/**
 * Tetto dell'attesa CDN. Senza una scadenza unica il caso peggiore era 4 GET (manifest e shard, poi la
 * rilettura) x 2 tentativi x 30 s = 4 minuti piu' 4 s di backoff (prima della #140 2 x 4 x 60 s = 8 minuti):
 * piu' di un ottavo della scadenza morbida di 30 minuti del run e, con un cap di sezione stretto, di piu'.
 * Ora `JOBS_FORMAT_TOTAL_BUDGET_MS` vale per lettura e rilettura INSIEME (2 minuti): ogni GET riceve
 * `min(JOBS_FORMAT_GET_TIMEOUT_MS, quota del tempo restante)` e la scadenza e' imposta anche sull'attesa del GET
 * (che coi suoi tentativi interni potrebbe superarla), e alla scadenza la richiesta in volo e i suoi tentativi sono ANNULLATI
 * (`AbortController` passato a `getRewireUrl`: non resta nessuna richiesta residua). La quota e' meta' del resto per i GET della PRIMA lettura
 * (una lettura lenta non puo' affamare la rilettura) e tutto il resto per la rilettura. A budget esaurito il formato salta con
 * `shard-unavailable` e causa `budget`; una CDN muta o un set non coerente fanno saltare con le altre cause.
 */
export const JOBS_FORMAT_GET_TIMEOUT_MS = 30_000;
export const JOBS_FORMAT_GET_RETRIES = 2;
export const JOBS_FORMAT_TOTAL_BUDGET_MS = 120_000;

/**
 * Freschezza del dato: un set integro (hash e conteggio) e' la prova che manifest e shard sono della stessa
 * build, non che la build sia recente. Un `generatedAt` piu' vecchio del limite (o assente, o illeggibile) fa
 * saltare il formato con causa `stale-data` / `freshness-missing`, come `hash-mismatch`: l'articolo non
 * fallisce, la sezione ripiega sul percorso normale.
 *
 * Perche' 20 ore. Gli shard `jobs-by-canton/` escono dalla build completa del sito
 * (`build-plugins/localeJobsSplitPlugin.ts`, `closeBundle`: `generatedAt` e' l'ora della build) e arrivano
 * sulla CDN con `deploy-publish.yml` (la fast-publish ogni 30 minuti scrive nei repo degli shard per
 * cantone, non su questa directory). Misura 2026-12-06 sulle esecuzioni riuscite di `deploy-publish.yml`
 * (`gh run list`, da 2026-11-20: 46 pubblicazioni): mediana 5,0 ore fra due pubblicazioni, p90 16,5 ore, e
 * un massimo di 67 ore causato dall'interruzione del 28/11-01/12 (corpus sospeso). Nei 3 giorni piu'
 * recenti (da 2026-12-03) l'intervallo massimo e' 9,7 ore. Piu' la latenza build-pubblicazione (il manifest
 * letto alle 08:37Z il 2026-12-06 era stato generato alle 04:06Z, 4,5 ore prima). Il limite e' circa 2 volte
 * l'intervallo massimo del funzionamento normale (2 x 9,7 = 19,4, arrotondato a 20 ore): sopra, il sito non
 * ha pubblicato per un ciclo intero e l'elenco dei «nuovi» sarebbe sfasato di una giornata o piu'.
 */
export const JOBS_FORMAT_MAX_DATA_AGE_MS = 20 * 3_600_000;

/** Un `generatedAt` nel futuro oltre questa tolleranza (scarto di orologio fra build e runner) non prova nulla. */
export const JOBS_FORMAT_FUTURE_SKEW_MS = 5 * 60_000;

/** Prima riga del SOURCE CONTENT: il gate post-generazione riconosce il formato da qui. */
export const JOBS_FORMAT_MARKER = '[FORMATO ANNUNCI NUOVI CANTONALE]';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_TITLE_CHARS = 120;
const MAX_COMPANY_CHARS = 80;
const MAX_COMUNE_CHARS = 40;

// ── La manopola ──────────────────────────────────────────────────────────────

/** Le sezioni in lista (stessa sintassi di `CANTON_NONNEWS_SECTIONS`). */
export function parseJobsFormatSections(raw) {
  return parseEnabledCantonSections(raw);
}

/** `section` e' in lista nell'ambiente dato? Assente o vuoto = no. */
export function isJobsFormatSection(section, env = process.env) {
  return parseJobsFormatSections(env?.[CANTON_JOBS_FORMAT_ENV]).sections.has(section);
}

/**
 * Il formato gira in questo punto del run? Solo con la lista in Remote Config E
 * dopo che il pool notizie non ha prodotto un articolo (`newsSuccess` e
 * `candidateSuccess` falsi), e mai in dry-run o a budget wall-clock finito.
 *
 * @returns {{ run: boolean, reason: 'ok' | 'not-canton' | 'disabled' | 'news-pool-not-empty' | 'dry-run' | 'wall-budget' }}
 */
export function shouldRunJobsFormat({
  section, env = process.env, newsSuccess = false, candidateSuccess = false, dryRun = false, wallExceeded = false,
} = {}) {
  if (!cantonCodeOfSection(section)) return { run: false, reason: 'not-canton' };
  if (!isJobsFormatSection(section, env)) return { run: false, reason: 'disabled' };
  if (newsSuccess || candidateSuccess) return { run: false, reason: 'news-pool-not-empty' };
  if (dryRun) return { run: false, reason: 'dry-run' };
  if (wallExceeded) return { run: false, reason: 'wall-budget' };
  return { run: true, reason: 'ok' };
}

// ── Testo ────────────────────────────────────────────────────────────────────

/** Minuscolo, senza accenti, spazi collassati: la forma di confronto. */
export function foldText(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Testo da dato esterno: senza caratteri di controllo ne' spazi multipli. */
function cleanText(value) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[`\\]/g, '')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Agenzie ──────────────────────────────────────────────────────────────────

/**
 * Chiavi (`companyKey`) dei crawler dedicati a una agenzia di collocamento nei
 * dati del 2026-12-05 (shard BE, GR, VS, ZH; 16.200 annunci, 1.241 datori).
 */
export const AGENCY_COMPANY_KEYS = Object.freeze([
  'fachkraft', 'sta', 'stellenpartner', 'stellentreff', 'yellowshark',
  'opus-personal', 'grischapersonal', 'med-ipersonal',
]);

/**
 * Nomi di agenzie trovati nei datori degli stessi dati (conteggio degli
 * annunci fra parentesi): fachkraft.ch (1085), STA Personal (786), yellowshark
 * (401), Adecco (286), Stellenpartner (167), Stellentreff (149), Opus Personal
 * (63), Grischa Personal (39), Müntener & Thomas (39), iPersonal (36), Accès
 * Personnel (19), OK Job (18), Alfa Personal (15), MediPersonal (13), AGAT
 * Placements (11), Michael Page (10), DEKRA Arbeit (9), Randstad (8), Manpower
 * (5), leteam (14), Opus Emploi (7), Nouvel Emploi (5) e la coda lunga. Adecco e le altre arrivano da SECO Job-Room con un
 * `companyKey` condiviso (`seco-jobroom`): per loro decide solo il nome.
 */
const AGENCY_BRANDS = [
  'adecco', 'randstad', 'manpower', 'hays', 'michael page', 'kelly services', 'gi group', 'robert half',
  'robert walters', 'careerplus', 'yellowshark', 'fachkraft', 'stellenpartner', 'stellentreff', 'ok job',
  'agat', 'sigma talent', 'dekra arbeit', 'prime international jobs', 'intelligent job',
  'new work human resources', 'swiss link interim', 'point service interim', 'team personnel solutions',
  'valjob', 'value job services', 'le job', 'job first', 'moreno placements', 'acces personnel',
  'leteam', 'work selection', 'workmanagement', 'woma work management', 'academic work', 'rent a person',
  'work24', 'muntener & thomas', 'muntener and thomas',
  // Allineati all'elenco dei marchi di agenzia del classificatore SECO del sito
  // (scripts/lib/prospector/seco-staffing-classifier.mjs, KNOWN_STAFFING_BRAND_ALIASES):
  // il corpus non importa dal sito, quindi i marchi che il nostro filtro non coglieva con
  // le parole di collocamento sono ripetuti qui. I nomi con `personal`/`personnel`/`interim`/
  // `emploi` li prende gia' AGENCY_NAME_RX.
  'albedis', 'anker swiss', 'baumont', 'carejob', 'das team', 'experis', 'fed group', 'ficoba', 'flexsis',
  'g and l partner', 'gi life sciences', 'hotelis', 'il team', 'job ticino', 'medicalis', 'north south',
  'pemsa', 'sigma valais', 'sorgeco', 'swag swiss work', 'uniman', 'work management',
];

/**
 * Parole che dichiarano il mestiere di un datore. Per il tedesco `personal` conta solo nelle forme
 * dell'agenzia: `Personal` come parola o suffisso finale («Alfa Personal», «iPersonal», «MediPersonal») e i
 * composti di collocamento (Personalvermittlung, Personaldienstleistungen, Personalberatung,
 * Personalleasing, Personalverleih, Personalrekrutierung, Personalagentur) e i plurali «Personaldienste» e
 * «Personalleistungen» (nomi di agenzie nei dati). Un'azienda con un ufficio del
 * personale («Muster AG, Personalabteilung», «Personalamt», «Personaldienst») NON e' un'agenzia: il suo
 * annuncio e' diretto. Poi i termini di collocamento e prestito delle altre lingue. Un falso positivo toglie
 * un datore dall'elenco: l'errore sta dal lato sicuro, ma non per una parola che compare nel reparto di un'azienda.
 */
const AGENCY_NAME_RX = new RegExp([
  '\\b[a-z]*personal\\b', // Personal, iPersonal, MediPersonal, Opus Personal
  '\\bpersonal(?:vermittl|dienstleist|berat|leasing|verleih|rekrutier|agentur|dienste\\b|leistungen\\b)[a-z]*', // Personalvermittlung, Personaldienstleistungen, Personalberatung, Personaldienste (plurale), Personalleistungen
  '\\bpersonnel\\b',
  '\\bstellenvermittlung\\b',
  '\\barbeitsvermittlung\\b',
  '\\btemporar[a-z]*', // «Temporär», «Temporärbüro» dopo foldText: temporar, temporarburo
  '\\btemporair[a-z]*', // temporaire(s), travail temporaire
  '\\btemporane[oai]\\b', // lavoro temporaneo
  '\\blavoro (?:temporaneo|interinale)\\b',
  '\\binterinal[ei]\\b',
  '\\bsomministrazione\\b',
  '\\binterim[a-z]*', // interim, interimaire
  '\\bplacements?\\b',
  '\\bemplois?\\b',
  '\\bressources humaines\\b',
  '\\bhuman resources\\b',
  '\\bstaffing\\b',
  '\\bzeitarbeit\\b',
  '\\bheadhunt',
  '\\bexecutive search\\b',
].join('|'));

// Tutti i pattern di agenzia girano sullo STESSO testo normalizzato con foldText (minuscolo, senza accenti): anche i marchi.
const AGENCY_BRAND_RX = new RegExp(`(?<![a-z0-9])(?:${AGENCY_BRANDS.map((b) => foldText(b).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?![a-z0-9])`);

/** Il datore dell'annuncio e' un'agenzia di collocamento o di lavoro interinale? */
export function isAgencyEmployer(job) {
  const key = foldText(job?.companyKey);
  if (key && AGENCY_COMPANY_KEYS.includes(key)) return true;
  const name = foldText(job?.company).replace(/[.!]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return false;
  return AGENCY_BRAND_RX.test(name) || AGENCY_NAME_RX.test(name);
}

// ── Comune ───────────────────────────────────────────────────────────────────

/**
 * Cantoni che portano il nome della propria citta': un `addressLocality`
 * «Bern» e' la citta', non un'indicazione regionale.
 */
const CITY_NAMED_CANTONS = new Set([
  'bern', 'berne', 'berna', 'zurich', 'zurigo', 'basel', 'bale', 'basilea', 'genf', 'geneve', 'geneva', 'ginevra',
  'luzern', 'lucerne', 'lucerna', 'freiburg', 'fribourg', 'friburgo', 'neuchatel', 'neuenburg', 'solothurn',
  'soleure', 'soletta', 'schaffhausen', 'schaffhouse', 'sciaffusa', 'zug', 'zoug', 'zugo', 'glarus', 'glaris',
  'glarona', 'schwyz', 'svitto', 'uri', 'appenzell', 'appenzello', 'st. gallen', 'san gallo', 'saint-gall',
]);

const REGION_ONLY_NAMES = (() => {
  const names = new Set(['svizzera', 'schweiz', 'suisse', 'switzerland', 'tessin']);
  for (const perLocale of Object.values(CANTON_DISPLAY_NAMES_I18N)) {
    for (const name of Object.values(perLocale)) {
      const folded = foldText(name);
      if (folded && !CITY_NAMED_CANTONS.has(folded)) names.add(folded);
    }
  }
  return names;
})();

/**
 * Il comune dell'annuncio. Il dataset a volte mette il NOME DEL CANTONE in
 * `addressLocality` («Vallese») o un CAP davanti alla localita' («2503 Biel»):
 * il primo non e' un comune, il secondo si pulisce.
 *
 * @returns {string} '' se nessun campo da' un comune
 */
export function resolveComune(job) {
  for (const raw of [job?.addressLocality, job?.location]) {
    const name = cleanText(raw).replace(/^\d{4}\s+/, '').trim();
    if (!name || name.length > MAX_COMUNE_CHARS) continue;
    if (REGION_ONLY_NAMES.has(foldText(name))) continue;
    return name;
  }
  return '';
}

/**
 * Unisce le varianti bilingui («Biel», «Bienne», «Biel/Bienne») sulla forma
 * composta che compare nei dati stessi.
 *
 * @param {Iterable<string>} names
 * @returns {(name: string) => string}
 */
export function buildComuneCanonicalizer(names) {
  const compounds = new Map();
  for (const name of names) {
    if (!name || !name.includes('/')) continue;
    compounds.set(name, (compounds.get(name) || 0) + 1);
  }
  const byPart = new Map();
  for (const [compound, count] of compounds) {
    for (const part of compound.split('/')) {
      const key = foldText(part);
      const current = byPart.get(key);
      // A parita' di frequenza vince la forma con il confronto piu' basso: non dipende dall'ordine dei record.
      if (!key || (current && (current.count > count || (current.count === count && compareText(current.compound, compound) <= 0)))) continue;
      byPart.set(key, { compound, count });
    }
  }
  return (name) => byPart.get(foldText(name))?.compound ?? name;
}

// ── Il dato ──────────────────────────────────────────────────────────────────

/** Causa dichiarata del salto per set non completo (`pickJobsFormat` -> `shard-incomplete`). */
export class JobsShardIncompleteError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'JobsShardIncompleteError';
    this.detail = detail;
  }
}

/**
 * Salto del formato per una causa dichiarata (`pickJobsFormat` -> `shard-unavailable` con `cause`):
 * `hash-mismatch` (i byte dello shard non sono quelli del manifest, anche dopo la rilettura),
 * `manifest-senza-hash` (il manifest non porta lo sha256 dello shard: fail-closed, niente ripiego sul
 * solo conteggio), `budget` (scadenza unica di lettura e rilettura esaurita), `stale-data` (data della build oltre
 * `JOBS_FORMAT_MAX_DATA_AGE_MS`) e `freshness-missing` (data assente, illeggibile o nel futuro): vedi `assertTrustedShard`.
 */
export class JobsShardUnavailableError extends Error {
  constructor(cause, message, detail) {
    super(message);
    this.name = 'JobsShardUnavailableError';
    this.cause = cause;
    this.detail = detail;
  }
}

/** sha256 esadecimale dei byte del testo letto (UTF-8, come li ha scritti il sito). */
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Chiave dello shard nel manifest del sito: `cantonShardFileName(key, locale)` senza `.json`
 * (`services/jobCantonShards.ts` del sito: `${cantonKey}-${locale}.json`), cioe' `BE-it`.
 */
const shardManifestKey = (shardKey, locale) => `${shardKey}-${locale}`;

/**
 * Una lettura di manifest e shard. `bust` aggiunge un parametro alla URL per la rilettura: dopo un
 * deploy la CDN puo' servire il manifest nuovo con lo shard vecchio (o il contrario), e la stessa URL
 * darebbe la stessa risposta dalla cache.
 *
 * L'identita' della build si prova con il CONTENUTO: lo sha256 del testo dello shard, calcolato prima
 * di `JSON.parse`, deve essere quello che il manifest dichiara per quel file. Hash assente nel manifest
 * = `JobsShardUnavailableError('manifest-senza-hash')` (nessuna lettura dello shard). Hash diverso =
 * `hashOk: false` e nessun parse: la decisione (rilettura o salto) e' di chi chiama.
 */
async function readShardOnce(shardKey, { getUrl, dir, locale, timeoutMs, retries, bust = '' }) {
  const manifestUrl = `${dir}/manifest.json`;
  const shardUrl = `${dir}/${shardKey}-${locale}.json`;
  const suffix = bust ? `?r=${bust}` : '';
  let manifest;
  try {
    manifest = JSON.parse(await getUrl(`${manifestUrl}${suffix}`, { timeoutMs, retries }));
  } catch (e) {
    if (e instanceof JobsShardUnavailableError) throw e;
    throw new Error(`manifest illeggibile (${manifestUrl}): ${e?.message || e}`);
  }
  const expected = manifest?.byCanton?.[shardKey];
  if (!Number.isInteger(expected) || expected < 0) throw new Error(`manifest senza conteggio per ${shardKey}`);
  const expectedHash = manifest?.sha256?.[shardManifestKey(shardKey, locale)];
  if (typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedHash)) {
    throw new JobsShardUnavailableError(
      'manifest-senza-hash',
      `manifest senza sha256 per ${shardManifestKey(shardKey, locale)}: nessun ripiego sul solo conteggio`,
      { shard: shardKey },
    );
  }
  let text;
  try {
    text = await getUrl(`${shardUrl}${suffix}`, { timeoutMs, retries });
  } catch (e) {
    if (e instanceof JobsShardUnavailableError) throw e;
    throw new Error(`shard illeggibile (${shardUrl}): ${e?.message || e}`);
  }
  const actualHash = sha256Hex(String(text));
  const hashOk = actualHash === expectedHash.toLowerCase();
  let jobs = null;
  if (hashOk) {
    try {
      jobs = JSON.parse(text);
    } catch (e) {
      throw new Error(`shard illeggibile (${shardUrl}): ${e?.message || e}`);
    }
    if (!Array.isArray(jobs)) throw new Error(`shard ${shardKey} non e' un array`);
  }
  return { jobs, expected, manifest, url: shardUrl, hashOk, expectedHash, actualHash };
}

/**
 * Legge lo shard del cantone e il manifest. Lancia con una causa leggibile se la
 * produzione non risponde o se il manifest non ha il conteggio del cantone.
 *
 * Il set deve essere della STESSA BUILD del manifest, e lo prova il contenuto, non il conteggio (la CDN
 * puo' servire lo shard del deploy precedente con un manifest nuovo dallo stesso totale): il sito pubblica
 * nel manifest lo sha256 dei byte di ogni shard (`sha256`, chiave `BE-it`), calcolato sugli stessi byte
 * scritti nella stessa build, e qui si confronta lo sha256 dei byte letti, prima di `JSON.parse`. Il set e'
 * completo solo se l'hash c'e', e' uguale E `jobs.length === expected`.
 *   - hash diverso: UNA rilettura con parametro anti-cache (skew CDN fra due deploy); se ancora diverso,
 *     `JobsShardUnavailableError('hash-mismatch')`;
 *   - hash assente nel manifest: `JobsShardUnavailableError('manifest-senza-hash')`, subito, fail-closed;
 *   - hash uguale ma conteggio diverso (manifest incoerente): una rilettura, poi `JobsShardIncompleteError`;
 *   - scadenza unica `budgetMs` per lettura e rilettura insieme: ogni GET riceve `min(timeoutMs, resto)`,
 *     a budget esaurito `JobsShardUnavailableError('budget')`.
 * `getUrl` e' iniettabile (test): di default `getRewireUrl`, con lo UA descrittivo e i tentativi su 5xx/429.
 *
 * @returns {Promise<{ jobs: any[], expected: number, generatedAt: string | null, url: string, rereads: number }>}
 */
export async function fetchCantonJobsShard(shardKey, { getUrl = getRewireUrl, base = JOBS_FORMAT_CDN_BASE, locale = 'it', timeoutMs = JOBS_FORMAT_GET_TIMEOUT_MS, retries = JOBS_FORMAT_GET_RETRIES, budgetMs = JOBS_FORMAT_TOTAL_BUDGET_MS, now = () => Date.now() } = {}) {
  const dir = `${base}/jobs-by-canton`;
  const deadline = now() + budgetMs;
  const budgetError = () => new JobsShardUnavailableError('budget', `budget di ${budgetMs} ms esaurito leggendo ${shardKey}`, { shard: shardKey, budgetMs });
  // Ogni GET: timeout = min(timeoutMs, quota del tempo restante), e l'attesa stessa e' tagliata alla
  // stessa quota (con i suoi tentativi interni un GET potrebbe altrimenti superarla). La PRIMA lettura
  // puo' usare al massimo meta' del tempo restante a ogni GET (`share` 1/2): la meta' di una lettura lenta
  // ma riuscita resta sempre alla rilettura, che non puo' essere affamata. La rilettura usa tutto il resto.
  const guardedGetFor = (share) => async (url, opts) => {
    const remaining = Math.floor((deadline - now()) * share);
    if (remaining <= 0) throw budgetError();
    let timer;
    // Alla scadenza il formato smette di aspettare E annulla la richiesta (e i suoi tentativi): senza il
    // signal `getUrl` continuava in background fino a `retries` x `timeout` dopo il salto.
    const request = new AbortController();
    try {
      return await Promise.race([
        getUrl(url, { ...opts, timeoutMs: Math.min(opts.timeoutMs, remaining), signal: request.signal }),
        // Prima l'esito `budget`, poi l'annullamento: l'abort fa rifiutare `getUrl`, che altrimenti vincerebbe la gara con un errore `fetch`.
        new Promise((_, reject) => { timer = setTimeout(() => { reject(budgetError()); request.abort(); }, remaining); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const options = { getUrl: guardedGetFor(0.5), dir, locale, timeoutMs, retries };
  const isComplete = ({ jobs, hashOk, expected }) => hashOk && Array.isArray(jobs) && jobs.length === expected;
  let read = await readShardOnce(shardKey, options);
  let rereads = 0;
  if (!isComplete(read)) {
    rereads = 1;
    read = await readShardOnce(shardKey, { ...options, getUrl: guardedGetFor(1), bust: String(now()) });
    if (!isComplete(read)) {
      if (!read.hashOk) {
        throw new JobsShardUnavailableError(
          'hash-mismatch',
          `shard ${shardKey}: sha256 dei byte letti diverso da quello del manifest, anche dopo la rilettura`,
          { shard: shardKey, expected: read.expectedHash.slice(0, 12), actual: read.actualHash.slice(0, 12), rereads },
        );
      }
      throw new JobsShardIncompleteError(
        `shard ${shardKey} non completo: ${read.jobs.length} annunci contro ${read.expected} del manifest, anche dopo la rilettura`,
        { shard: shardKey, actual: read.jobs.length, expected: read.expected, rereads },
      );
    }
  }
  const { manifest } = read;
  // `generatedAt` e' quello del manifest (build del sito); lo shard e' un array di annunci e non ha una data propria
  // (`shardGeneratedAt` resta null: se il sito la aggiungera', `assertTrustedShard` la controlla gia').
  return { jobs: read.jobs, expected: read.expected, generatedAt: typeof manifest.generatedAt === 'string' ? manifest.generatedAt : null, shardGeneratedAt: null, url: read.url, rereads };
}

/**
 * L'UNICO punto d'ingresso dei dati nel formato: un set e' affidabile solo se e' INTEGRO e FRESCO, e una sola
 * funzione verifica entrambe le cose. `pickJobsFormat` la applica a tutto cio' che `fetchShard` restituisce.
 *   - integro: `jobs` e' un array e il conteggio e' quello dichiarato (`expected`, intero). La prova dei byte
 *     (sha256 contro il manifest) e' di `fetchCantonJobsShard`, che e' l'unico lettore e lancia prima di arrivare qui;
 *   - fresco: la data del manifest (`generatedAt`, obbligatoria) e quella dello shard (`shardGeneratedAt`, se c'e')
 *     sono leggibili, non nel futuro oltre `futureSkewMs` e non piu' vecchie di `maxAgeMs`.
 * Lancia `JobsShardIncompleteError` (conteggio), `JobsShardUnavailableError('freshness-missing')` (data assente,
 * illeggibile o nel futuro) o `JobsShardUnavailableError('stale-data')` (piu' vecchia del limite).
 *
 * @returns {object} lo stesso `shard`, verificato
 */
export function assertTrustedShard(shard, { shardKey = null, now = Date.now(), maxAgeMs = JOBS_FORMAT_MAX_DATA_AGE_MS, futureSkewMs = JOBS_FORMAT_FUTURE_SKEW_MS } = {}) {
  const label = shardKey ? `shard ${shardKey}` : 'shard';
  if (!shard || !Array.isArray(shard.jobs)) throw new Error(`${label} senza un elenco di annunci`);
  if (!Number.isInteger(shard.expected) || shard.jobs.length !== shard.expected) {
    throw new JobsShardIncompleteError(
      `${label} non completo: ${shard.jobs.length} annunci contro ${shard.expected ?? 'nessun conteggio'} dichiarati`,
      { shard: shardKey, actual: shard.jobs.length, expected: shard.expected ?? null, rereads: shard.rereads ?? 0 },
    );
  }
  const check = (source, value, required) => {
    if (value === null || value === undefined) {
      if (!required) return;
      throw new JobsShardUnavailableError('freshness-missing', `${label}: ${source} assente, la freschezza non e' dimostrata`, { shard: shardKey, source, problem: 'missing' });
    }
    const ms = parseTime(value);
    if (ms === null) {
      throw new JobsShardUnavailableError('freshness-missing', `${label}: ${source} illeggibile`, { shard: shardKey, source, problem: 'unreadable' });
    }
    if (ms - now > futureSkewMs) {
      throw new JobsShardUnavailableError('freshness-missing', `${label}: ${source} nel futuro (${new Date(ms).toISOString()}), non prova la freschezza`, { shard: shardKey, source, problem: 'future', generatedAt: new Date(ms).toISOString() });
    }
    const ageMs = now - ms;
    if (ageMs > maxAgeMs) {
      throw new JobsShardUnavailableError('stale-data', `${label}: ${source} di ${Math.round(ageMs / HOUR_MS)} ore fa, oltre il limite di ${Math.round(maxAgeMs / HOUR_MS)}`, { shard: shardKey, source, generatedAt: new Date(ms).toISOString(), ageHours: Math.round(ageMs / HOUR_MS), maxAgeHours: Math.round(maxAgeMs / HOUR_MS) });
    }
  };
  check('generatedAt del manifest', shard.generatedAt, true);
  check('generatedAt dello shard', shard.shardGeneratedAt, false);
  return shard;
}

// ── Selezione ────────────────────────────────────────────────────────────────

const TEXT_COLLATOR = new Intl.Collator('it', { sensitivity: 'base' });
/** Confronto stabile: collator con locale fissa (mai quella del processo), poi confronto binario a parita'. */
export const compareText = (a, b) => {
  const x = String(a ?? ''); const y = String(b ?? '');
  return TEXT_COLLATOR.compare(x, y) || (x < y ? -1 : x > y ? 1 : 0);
};

const parseTime = (value) => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Un istante dopo `now` non e' mai valido: nessuna tolleranza sul futuro, in nessun punto. */
const isAfterNow = (ms, now) => ms > now;

/**
 * L'annuncio nella forma usata dal formato, o `null` se manca un campo che
 * l'elenco richiede (id, slug, titolo, datore, comune, `firstSeenAt` valido e
 * non nel futuro). I campi sono ripuliti; nessun campo di stipendio passa.
 */
function normalizeJob(raw, { now, canonicalize }) {
  const id = cleanText(raw?.id);
  const slug = typeof raw?.slug === 'string' ? raw.slug.trim() : '';
  const title = cleanText(raw?.title);
  const company = cleanText(raw?.company);
  const comuneRaw = resolveComune(raw);
  const firstSeenMs = parseTime(raw?.firstSeenAt);
  if (!id || !/^[a-z0-9][a-z0-9-]*$/i.test(slug) || !title || !company || !comuneRaw || firstSeenMs === null) return null;
  if (title.length > MAX_TITLE_CHARS || company.length > MAX_COMPANY_CHARS) return null;
  if (isAfterNow(firstSeenMs, now)) return null;
  return { id, slug, title, company, comune: canonicalize(comuneRaw), firstSeenMs };
}

/**
 * L'identita' di un annuncio grezzo, UNA sola funzione per tutto il formato (conteggi, elenco, trend, link):
 *   - con un `id` stabile della fonte l'identita' e' fonte + id: due annunci con id diversi non si fondono MAI,
 *     anche se datore, titolo e comune coincidono (sono due annunci distinti, per esempio due posti nello stesso
 *     comune); due righe con la stessa fonte e lo stesso id sono lo stesso annuncio;
 *   - senza `id` vale la chiave canonica datore + titolo + comune (testo normalizzato), per deduplicare i record
 *     che non hanno un identificatore; mancando anche una di queste parti l'annuncio e' unico (la sua riga);
 *   - un annuncio con `id` non si fonde con uno senza `id`, anche se i tre campi coincidono: l'assenza dell'id di
 *     uno dei due non prova che siano lo stesso annuncio.
 */
function adIdentity(raw, index, canonicalize) {
  const id = cleanText(raw?.id);
  if (id) return `id|${foldText(cleanText(raw?.source))}|${id}`;
  const company = foldText(cleanText(raw?.company));
  const title = foldText(cleanText(raw?.title));
  const comuneRaw = resolveComune(raw);
  const comune = comuneRaw ? foldText(canonicalize(comuneRaw)) : '';
  if (company && title && comune) return `ad|${company}|${title}|${comune}`;
  return `row|${index}`;
}

/**
 * Toglie i doppioni dall'insieme grezzo, mantenendo una sola riga per identita'. Vince la riga utilizzabile
 * dal formato (campi completi), poi quella con `firstSeenAt` valido e non futuro, poi la piu' vecchia (un
 * annuncio ricomparso non e' nuovo), poi l'`id` piu' basso: indipendente dall'ordine dei record.
 */
function dedupeAds(rows, { now, canonicalize }) {
  const rank = (raw) => {
    const ms = parseTime(raw?.firstSeenAt);
    const usable = ms !== null && !isAfterNow(ms, now);
    return { valid: normalizeJob(raw, { now, canonicalize }) ? 0 : 1, usable: usable ? 0 : 1, ms: usable ? ms : Infinity, id: cleanText(raw?.id) };
  };
  const better = (a, b) => (a.valid - b.valid) || (a.usable - b.usable) || (a.ms === b.ms ? 0 : a.ms - b.ms) || compareText(a.id, b.id);
  const best = new Map();
  rows.forEach((raw, index) => {
    const key = adIdentity(raw, index, canonicalize);
    const entry = { raw, rank: rank(raw) };
    const current = best.get(key);
    if (!current || better(entry.rank, current.rank) < 0) best.set(key, entry);
  });
  return [...best.values()].map((e) => e.raw);
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const stampOf = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

function countBy(items, keyOf) {
  const counts = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

const byCountThenName = (a, b) => b[1] - a[1] || compareText(a[0], b[0]);

/**
 * Sceglie fino a `size` annunci variati rispettando SEMPRE i tetti per datore e per comune.
 * L'ordine di ingresso (piu' recenti prima) e' quello dell'elenco. Se i tetti non lasciano
 * abbastanza annunci la lista resta piu' corta (sotto `JOBS_FORMAT_LIST_MIN` il formato salta
 * con `list-too-short`): meglio una lista corta che una lista che viola i tetti.
 */
function selectListed(fresh, size) {
  const picked = [];
  const perEmployer = new Map();
  const perComune = new Map();
  for (const job of fresh) {
    if (picked.length >= size) break;
    const employer = foldText(job.company);
    const comune = foldText(job.comune);
    if ((perEmployer.get(employer) || 0) >= JOBS_FORMAT_MAX_PER_EMPLOYER) continue;
    if ((perComune.get(comune) || 0) >= JOBS_FORMAT_MAX_PER_COMUNE) continue;
    picked.push(job);
    perEmployer.set(employer, (perEmployer.get(employer) || 0) + 1);
    perComune.set(comune, (perComune.get(comune) || 0) + 1);
  }
  return picked;
}

function landingPath(destinations, group, key) {
  const table = destinations?.[group];
  const entry = table?.[key];
  const path = typeof entry?.it === 'string' ? entry.it : '';
  return /^\/[^/\s]/.test(path) && path.endsWith('/') ? path : '';
}

/**
 * Il digest del giorno per un cantone: conteggi, elenco e segnali variabili,
 * tutti ricavati dal dato. Funzione pura.
 *
 * @param {object} args
 * @param {any[]} args.jobs righe dello shard
 * @param {string} args.shardKey chiave del cantone (`BE`, `GR`, `BASILEA`, ...)
 * @param {number} args.now
 * @param {number|null} [args.sinceMs] ultima pubblicazione del formato nella sezione
 * @param {number} [args.windowHours]
 * @param {object} [args.destinations] `body-link-destinations.json`
 * @param {(job: any) => boolean} [args.isAgency]
 */
export function buildJobsDigest({
  jobs, shardKey, now, sinceMs = null, windowHours = JOBS_FORMAT_WINDOW_HOURS,
  destinations = loadBodyLinkDestinations(), isAgency = isAgencyEmployer,
}) {
  const rows = Array.isArray(jobs) ? jobs : [];
  const canonicalize = buildComuneCanonicalizer(rows.map((j) => resolveComune(j)));
  const windowStart = Math.max(now - windowHours * HOUR_MS, Number.isFinite(sinceMs) ? sinceMs : -Infinity);
  const isNew = (ms) => ms !== null && ms > windowStart && !isAfterNow(ms, now);

  // UNA sola deduplicazione, per identita' dell'annuncio, PRIMA di ogni aggregazione: conteggio delle agenzie,
  // elenco, trend, soglie e datori nuovi leggono tutti lo stesso insieme senza doppioni.
  const agencyRows = [];
  const directRows = [];
  for (const raw of dedupeAds(rows, { now, canonicalize })) (isAgency(raw) ? agencyRows : directRows).push(raw);
  const agencyNew = agencyRows.filter((raw) => isNew(parseTime(raw?.firstSeenAt))).length;

  // Annunci nuovi non di agenzia con tutti i campi dell'elenco, piu' recenti prima.
  const fresh = directRows
    .map((raw) => normalizeJob(raw, { now, canonicalize }))
    .filter((job) => job && isNew(job.firstSeenMs))
    .sort((a, b) => b.firstSeenMs - a.firstSeenMs || compareText(a.id, b.id));

  // Il datore con piu' annunci nuovi (almeno 2): entra nel titolo, e' un nome del dato.
  const [topEmployerName, topEmployerCount] = [...countBy(fresh, (j) => j.company)].sort(byCountThenName)[0] || [null, 0];
  const topEmployer = topEmployerName && topEmployerCount >= 2 ? { name: topEmployerName, count: topEmployerCount } : null;

  const cantonLanding = landingPath(destinations, 'cantonLanding', shardKey);
  const withLink = (job) => ({ ...job, path: cantonLanding ? `${cantonLanding}${job.slug}/` : '' });
  const listSize = Math.min(JOBS_FORMAT_LIST_MAX, fresh.length);
  const listed = selectListed(fresh, listSize).map(withLink).filter((job) => job.path);

  // Comune dominante: solo con un numero minimo e una quota minima di annunci nuovi.
  const comuneCounts = [...countBy(fresh, (j) => j.comune)].sort(byCountThenName);
  const [topComune, topComuneCount] = comuneCounts[0] || [null, 0];
  const dominantComune = topComune && topComuneCount >= JOBS_FORMAT_DOMINANT_MIN_JOBS
    && topComuneCount / fresh.length >= JOBS_FORMAT_DOMINANT_MIN_SHARE
    ? { name: topComune, count: topComuneCount, share: topComuneCount / fresh.length }
    : null;

  // Professioni: tassonomia del sito applicata al titolo, mai il campo `sector`.
  const professionOf = (title) => matchProfessionTitle(title);
  const professionLabel = (id) => taxonomyEntry(id)?.label || id;
  const professionLanding = (id) => landingPath(destinations, 'professionCantonLanding', `${shardKey}/${id}`);
  const freshProfessions = [...countBy(fresh, (j) => professionOf(j.title))].sort(byCountThenName);
  const [leaderId, leaderCount] = freshProfessions[0] || [null, 0];
  const leaderProfession = leaderId && leaderCount >= JOBS_FORMAT_LEADER_MIN_JOBS
    ? { id: leaderId, label: professionLabel(leaderId), count: leaderCount, landing: professionLanding(leaderId) }
    : null;

  // Crescita: annunci ATTIVI comparsi negli ultimi 7 giorni contro i 7 precedenti. Gli annunci gia'
  // scaduti non sono nello shard: il confronto e' sui soli annunci ancora attivi e si dichiara cosi'.
  const trendDays = JOBS_FORMAT_TREND_DAYS * DAY_MS;
  const trendRows = directRows
    .map((raw) => ({ title: cleanText(raw?.title), ms: parseTime(raw?.firstSeenAt) }))
    .filter((j) => j.title && j.ms !== null && !isAfterNow(j.ms, now));
  const currentWeek = countBy(trendRows.filter((j) => j.ms > now - trendDays), (j) => professionOf(j.title));
  const previousWeek = countBy(trendRows.filter((j) => j.ms > now - 2 * trendDays && j.ms <= now - trendDays), (j) => professionOf(j.title));
  const growingProfessions = [...currentWeek]
    .map(([id, current]) => ({ id, label: professionLabel(id), current, previous: previousWeek.get(id) || 0, landing: professionLanding(id) }))
    .filter((p) => p.current >= JOBS_FORMAT_TREND_MIN_JOBS && p.current > p.previous)
    .sort((a, b) => (b.current - b.previous) - (a.current - a.previous) || b.current - a.current || compareText(a.id, b.id))
    .slice(0, 3);

  // Datori nuovi: tutti i loro annunci attivi nel cantone sono comparsi nella finestra (e nessuno
  // ha una data illeggibile). Non e' la prova che non abbiano mai assunto prima: gli scaduti non si vedono.
  const byEmployer = new Map();
  for (const raw of directRows) {
    const name = cleanText(raw?.company);
    if (!name || name.length > MAX_COMPANY_CHARS) continue;
    const key = foldText(name);
    const entry = byEmployer.get(key) || { name, total: 0, fresh: 0, unknown: false };
    entry.total += 1;
    // Grafie diverse dello stesso datore: vince la forma piu' bassa, non la prima incontrata.
    if (name < entry.name) entry.name = name;
    const ms = parseTime(raw?.firstSeenAt);
    if (ms === null) entry.unknown = true;
    else if (isNew(ms)) entry.fresh += 1;
    byEmployer.set(key, entry);
  }
  const newEmployers = [...byEmployer.values()]
    .filter((e) => !e.unknown && e.fresh > 0 && e.fresh === e.total)
    .sort((a, b) => b.fresh - a.fresh || compareText(a.name, b.name))
    .slice(0, 5)
    .map((e) => ({ name: e.name, count: e.fresh }));

  return {
    shardKey,
    cantonName: CANTON_DISPLAY_NAMES[shardKey] || shardKey,
    now,
    windowStart,
    windowHours: Math.round((now - windowStart) / HOUR_MS),
    shardTotal: rows.length,
    newCount: fresh.length,
    agencyNewCount: agencyNew,
    listed,
    topComuni: comuneCounts.slice(0, 3).map(([name, count]) => ({ name, count })),
    dominantComune,
    leaderProfession,
    growingProfessions,
    newEmployers,
    topEmployer,
    landings: {
      canton: cantonLanding,
      professions: [...new Map([leaderProfession, ...growingProfessions].filter((p) => p?.landing).map((p) => [p.landing, { label: p.label, path: p.landing }])).values()],
    },
  };
}

// ── Titolo, anti-template, SOURCE CONTENT ────────────────────────────────────

/**
 * Le varianti del titolo: una cornice corta (2-3 parole) e, per il resto, nomi
 * del dato (comune con piu' annunci, professione piu' presente, datore con piu'
 * annunci nuovi) e cifre. Il titolo e' anche la chiave del controllo
 * anti-template: una cornice lunga con il solo nome del cantone cambiato e' il
 * «clone» che il controllo scarta (Jaccard 0,6 sullo scheletro, senza nomi di
 * cantone ne' cifre), e confrontata con 90 giorni di articoli degli altri
 * cantoni chiuderebbe il formato dopo pochi giorni. Tre cornici; l'ordine di
 * partenza dipende da sezione e giorno e, se una somiglia a un articolo recente
 * di un altro cantone, si passa alla successiva.
 */
export function headlineVariants(digest) {
  const { newCount: n, cantonName: canton } = digest;
  const parts = [
    digest.dominantComune?.name || digest.topComuni[0]?.name || '',
    digest.leaderProfession?.label.toLowerCase() || '',
    digest.topEmployer?.name || '',
  ].filter(Boolean).join(', ');
  const tail = parts ? `, ${parts}` : '';
  return [
    `${canton}: ${n} nuovi annunci di lavoro${tail}`,
    parts ? `${parts}: ${n} offerte appena pubblicate nel canton ${canton}` : `${n} offerte appena pubblicate nel canton ${canton}`,
    `Lavoro nel canton ${canton}, ${n} annunci${parts ? `: ${parts}` : ''}`,
  ];
}

/** Indice di partenza fra le varianti: stabile per sezione e giorno, diverso fra cantoni. */
export function headlineStart(section, now, size) {
  if (!size) return 0;
  let salt = 0;
  for (const ch of `${section}|${dayOf(now)}`) salt = (salt * 31 + ch.charCodeAt(0)) >>> 0;
  return salt % size;
}

/** Il primo titolo (in ordine di rotazione) che non assomiglia a un articolo di un altro cantone. */
export function chooseHeadline(digest, { section, otherCantonArticles = [] } = {}) {
  const variants = headlineVariants(digest);
  const start = headlineStart(section, digest.now, variants.length);
  const clones = [];
  for (let offset = 0; offset < variants.length; offset++) {
    const headline = variants[(start + offset) % variants.length];
    const clone = findTemplateClone({ keyword: headline }, otherCantonArticles);
    if (!clone) return { headline, clones };
    clones.push({ headline, clone: clone.id, sim: clone.sim });
  }
  return { headline: null, clones };
}

/** URL «fonte» dell'articolo: la landing del cantone, con il giorno come parametro identificante. */
export function jobsFormatSourceUrl(digest) {
  return `${JOBS_FORMAT_SITE_BASE}${digest.landings.canton}?nuovi=${dayOf(digest.now)}`;
}

const absoluteSite = (path) => `${JOBS_FORMAT_SITE_BASE}${path}`;

/**
 * Il SOURCE CONTENT della generazione: il dataset in forma di righe, le regole
 * del formato (che prevalgono su quelle generali dove le contraddicono) e i soli
 * percorsi di pagine che l'articolo puo' linkare. Ogni cifra dell'articolo deve
 * stare qui: e' cio' che `verifyJobsFormatArticle` controlla.
 */
export function buildJobsFormatSourceContent(digest) {
  const lines = [
    JOBS_FORMAT_MARKER,
    'Formato: nuovi annunci di lavoro nel cantone',
    `Cantone: ${digest.cantonName}`,
    `Dato: elenco degli annunci di lavoro attivi su frontaliereticino.ch, letto il ${stampOf(digest.now)} (UTC)`,
    `Periodo osservato: dal ${stampOf(digest.windowStart)} al ${stampOf(digest.now)} (UTC), circa ${digest.windowHours} ore`,
    `Annunci nuovi di datori diretti nel periodo (non di agenzie di collocamento): ${digest.newCount}`,
    `Annunci nuovi di agenzie di collocamento, esclusi dal conteggio e dall'elenco: ${digest.agencyNewCount}`,
    `Annunci mostrati nell'elenco: ${digest.listed.length}`,
    'Angolo editoriale: aggiornamento di servizio per chi cerca lavoro nel cantone, con gli annunci appena comparsi e cosa dicono i dati.',
    '',
    'REGOLE DI QUESTO FORMATO (valgono al posto delle regole generali dove le contraddicono):',
    '- Usa SOLO titoli, datori, comuni, date e cifre scritti qui sotto: non aggiungere annunci, requisiti, orari, stipendi o altre cifre. Se un dato non c\'e\', non dirlo.',
    '- Nessuno stipendio, nessuna cifra in franchi: il dataset non contiene retribuzioni verificate.',
    '- Elenca TUTTI gli annunci dell\'ELENCO con titolo, datore e comune. Ogni titolo e\' un link Markdown al percorso indicato, ad esempio [titolo](/percorso/dell-annuncio/): per questo formato i percorsi del sito indicati qui sotto sono link ammessi.',
    '- I segnali dal dato vanno spiegati in prosa con i numeri indicati; i confronti riguardano solo gli annunci ancora attivi.',
    '- Non nominare agenzie di collocamento e non citare altri siti.',
    '',
    'SEGNALI DAL DATO:',
  ];

  const signals = [];
  if (digest.dominantComune) {
    signals.push(`- Comune dominante: ${digest.dominantComune.name}, con ${digest.dominantComune.count} annunci nuovi su ${digest.newCount}.`);
  } else if (digest.topComuni.length) {
    signals.push(`- Nessun comune domina: i piu' presenti sono ${digest.topComuni.map((c) => `${c.name} (${c.count})`).join(', ')}.`);
  }
  if (digest.leaderProfession) {
    signals.push(`- Professione piu' presente fra i nuovi annunci (dal titolo): ${digest.leaderProfession.label}, ${digest.leaderProfession.count} annunci.`);
  }
  if (digest.growingProfessions.length) {
    signals.push(`- Professioni in crescita rispetto alla settimana prima (annunci ancora attivi comparsi negli ultimi ${JOBS_FORMAT_TREND_DAYS} giorni contro i ${JOBS_FORMAT_TREND_DAYS} precedenti):`);
    for (const p of digest.growingProfessions) signals.push(`  - ${p.label}: ${p.current} contro ${p.previous}`);
  }
  if (digest.newEmployers.length) {
    signals.push('- Datori che compaiono per la prima volta fra gli annunci attivi del cantone (tutti i loro annunci sono nuovi):');
    for (const e of digest.newEmployers) signals.push(`  - ${e.name}: ${e.count} ${e.count === 1 ? 'annuncio' : 'annunci'}`);
  }
  if (!signals.length) signals.push('- Nessun segnale sopra soglia: descrivi solo l\'elenco.');
  lines.push(...signals, '');

  lines.push('PAGINE DEL SITO COLLEGABILI (percorsi ammessi, oltre a quelli degli annunci):');
  lines.push(`- Pagina: ${digest.landings.canton} — tutti gli annunci di lavoro nel canton ${digest.cantonName}`);
  for (const p of digest.landings.professions) lines.push(`- Pagina: ${p.path} — annunci di ${p.label.toLowerCase()} nel cantone`);
  lines.push('', `ELENCO ANNUNCI (${digest.listed.length}):`);
  digest.listed.forEach((job, i) => {
    lines.push(`${i + 1}. ${job.title} | Datore: ${job.company} | Comune: ${job.comune} | Comparso il: ${dayOf(job.firstSeenMs)} | Link: ${job.path}`);
  });
  return lines.join('\n');
}

// ── Orchestrazione ───────────────────────────────────────────────────────────

/**
 * Ultima pubblicazione del formato nella sezione, dal ledger URL (chiavi `?nuovi=YYYY-MM-DD`). Un `ts`
 * nel futuro non e' un'ora di pubblicazione credibile (orologio sbagliato, ledger scritto a mano): con `now`
 * il risultato e' limitato a `min(ts, now)`, cosi' una voce futura non puo' tenere la finestra
 * chiusa oltre l'istante corrente, e `onFuture({ key, ts, now })` la segnala (il chiamante scrive il log).
 */
export function lastJobsFormatRunMs(ledger, { now = null, onFuture = null } = {}) {
  let last = null;
  for (const [key, value] of Object.entries(ledger || {})) {
    if (!/[?&]nuovi=\d{4}-\d{2}-\d{2}/.test(key)) continue;
    let ts = parseTime(readLedgerEntry(value)?.ts);
    if (ts !== null && Number.isFinite(now) && isAfterNow(ts, now)) {
      if (typeof onFuture === 'function') onFuture({ key, ts, now });
      ts = now;
    }
    if (ts !== null && (last === null || ts > last)) last = ts;
  }
  return last;
}

/** Gli articoli recenti degli ALTRI cantoni (id = slug del titolo) dai ledger di tutte le sezioni. */
export function recentOtherCantonArticles(ledgersBySection, section, { now = Date.now(), windowDays = 90 } = {}) {
  const out = [];
  for (const [name, ledger] of Object.entries(ledgersBySection || {})) {
    if (name === section || !name.startsWith('canton-')) continue;
    for (const value of Object.values(ledger || {})) {
      const entry = readLedgerEntry(value);
      if (!entry?.articleId) continue;
      const ts = parseTime(entry.ts);
      // Senza `ts` non si sa quanto sia vecchia: fuori dal confronto recente.
      if (ts === null || isAfterNow(ts, now) || now - ts > windowDays * DAY_MS) continue;
      out.push({ id: entry.articleId, section: name });
    }
  }
  return out;
}

/**
 * Prepara l'articolo del giorno per la sezione, o dichiara perche' si salta.
 *
 * Esiti `ok: false` (`reason`): `unknown-canton`, `already-published-today`,
 * `wall-budget` (il tempo residuo del run e' inferiore al budget di lettura: salta PRIMA del download),
 * `shard-unavailable` (con `cause`: `fetch`, `hash-mismatch`, `manifest-senza-hash`, `budget`, `stale-data`,
 * `freshness-missing`), `shard-incomplete`, `below-threshold`, `list-too-short`, `no-landing`,
 * `template-clone`. Mai lancia per un errore di rete: e' un esito.
 *
 * @returns {Promise<{ ok: true, digest: object, headline: string, sourceUrl: string, sourceContent: string, clones: any[] }
 *   | { ok: false, reason: string, detail?: any }>}
 */
export async function pickJobsFormat({
  section, now = Date.now(), ledger = {}, otherCantonArticles = [],
  fetchShard = fetchCantonJobsShard, destinations = loadBodyLinkDestinations(), isAgency = isAgencyEmployer,
  log = (line) => console.warn(line), remainingMs = Number.POSITIVE_INFINITY,
}) {
  const shardKey = cantonCodeOfSection(section);
  if (!shardKey) return { ok: false, reason: 'unknown-canton', detail: section };

  // Un solo articolo del formato per sezione e giorno: il controllo sul ledger viene PRIMA
  // del download di manifest e shard (fino a 1,5 MB), che la catena oraria ripeterebbe
  // a ogni giro senza poter pubblicare.
  const earlyLanding = landingPath(destinations, 'cantonLanding', shardKey);
  if (earlyLanding && ledger && Object.prototype.hasOwnProperty.call(ledger, newsUrlKey(`${JOBS_FORMAT_SITE_BASE}${earlyLanding}?nuovi=${dayOf(now)}`))) {
    return { ok: false, reason: 'already-published-today', detail: dayOf(now) };
  }

  // Il tempo che resta al run (`remainingMs`, dalla scadenza dei nuovi tentativi) si controlla PRIMA del download:
  // la lettura puo' durare fino a `JOBS_FORMAT_TOTAL_BUDGET_MS` e con meno tempo di cosi' non lascerebbe spazio
  // all'articolo. Il run prosegue nella catena di prima.
  if (Number.isFinite(remainingMs) && remainingMs < JOBS_FORMAT_TOTAL_BUDGET_MS) {
    return { ok: false, reason: 'wall-budget', detail: { remainingMs: Math.max(0, Math.round(remainingMs)), requiredMs: JOBS_FORMAT_TOTAL_BUDGET_MS } };
  }

  let shard;
  try {
    // Integro E fresco, in un solo punto: qualunque cosa restituisca `fetchShard` passa da qui.
    shard = assertTrustedShard(await fetchShard(shardKey), { shardKey, now });
  } catch (e) {
    // Set non completo anche dopo la rilettura: deferimento dichiarato, mai un articolo su un sottoinsieme.
    if (e instanceof JobsShardIncompleteError) return { ok: false, reason: 'shard-incomplete', detail: e.detail };
    // Causa dichiarata (hash-mismatch, manifest-senza-hash, budget, stale-data, freshness-missing): fail-closed, il run prosegue nella catena di prima.
    if (e instanceof JobsShardUnavailableError) return { ok: false, reason: 'shard-unavailable', cause: e.cause, detail: { cause: e.cause, ...e.detail } };
    return { ok: false, reason: 'shard-unavailable', cause: 'fetch', detail: String(e?.message || e) };
  }

  const digest = buildJobsDigest({
    jobs: shard.jobs, shardKey, now, destinations, isAgency,
    sinceMs: lastJobsFormatRunMs(ledger, {
      now,
      onFuture: ({ key, ts }) => log(`[jobs-format] ${section}: ts nel futuro nel ledger (${key}: ${new Date(ts).toISOString()}), la finestra riparte da adesso`),
    }),
  });
  if (!digest.landings.canton) return { ok: false, reason: 'no-landing', detail: shardKey };

  const sourceUrl = jobsFormatSourceUrl(digest);
  // Un solo articolo del formato per sezione e giorno: la catena oraria non ne produce un secondo.
  if (ledger && Object.prototype.hasOwnProperty.call(ledger, newsUrlKey(sourceUrl))) {
    return { ok: false, reason: 'already-published-today', detail: dayOf(now) };
  }
  if (digest.newCount < JOBS_FORMAT_MIN_NEW) {
    return {
      ok: false,
      reason: 'below-threshold',
      detail: { new: digest.newCount, required: JOBS_FORMAT_MIN_NEW, agencyExcluded: digest.agencyNewCount, windowHours: digest.windowHours },
    };
  }
  if (digest.listed.length < JOBS_FORMAT_LIST_MIN) {
    return { ok: false, reason: 'list-too-short', detail: { listed: digest.listed.length, required: JOBS_FORMAT_LIST_MIN } };
  }

  const { headline, clones } = chooseHeadline(digest, { section, otherCantonArticles });
  if (!headline) return { ok: false, reason: 'template-clone', detail: clones };
  return { ok: true, digest, headline, sourceUrl, sourceContent: buildJobsFormatSourceContent(digest), clones };
}

// ── Verifica dell'articolo contro il dato ────────────────────────────────────

const BODY_FIELD_RX = /^(?:title|excerpt|body\d+)$/;
// Ogni simbolo di valuta Unicode (categoria Sc: $ € £ ¥ ₣ ₹ ₽ ₩ ₺ ₪ ฿ ...), non un elenco da aggiornare a mano.
const CURRENCY_SYMBOL_CLASS = '[\\p{Sc}]';
const NUM_CORE = "\\d[\\d.,'’\\u00a0\\u202f ]*";
/**
 * Codici ISO 4217 (lista statica), TUTTI, comprese le sigle che sono anche parole o
 * acronimi (CAD, TRY, ALL, TOP, MAD, PHP, COP...): attaccato a un numero e' sempre una
 * valuta (`100 CAD`, `CAD 100`, `TRY 500`). La sigla isolata («disegnatore CAD») non e'
 * un importo e non si tocca; un numero seguito da lettere («CAD 3D») non e' un numero.
 */
const ISO_4217_CODES = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT', 'BGN', 'BHD', 'BIF', 'BMD', 'BND',
  'BOB', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY', 'COP', 'CRC', 'CUC', 'CUP', 'CVE', 'CZK',
  'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF',
  'GTQ', 'GYD', 'HKD', 'HNL', 'HRK', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY',
  'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW', 'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD', 'MAD', 'MDL',
  'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK',
  'NPR', 'NZD', 'OMR', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD', 'RUB', 'RWF', 'SAR', 'SBD',
  'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP', 'SZL', 'THB', 'TJS', 'TMT', 'TND',
  'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU', 'UZS', 'VES', 'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XOF',
  'XPF', 'YER', 'ZAR', 'ZMW', 'ZWL',
];
/**
 * Elenco CHIUSO di simboli e parole di valuta di `moneyAmount` (it, en, de, fr), con la grafia dei dati:
 * CHF, Fr, Fr., SFr, SFr., sFr, Franken, franchi, franco, francs, franc, EUR, euro, USD, GBP, dollari, Dollar,
 * pounds... (i simboli sono in `CURRENCY_SYMBOL_CLASS`, i codici ISO in `ISO_4217_CODES`).
 */
const CURRENCY_WORDS = [
  'schweizer franken', 'franchi svizzeri', 'swiss francs?', 'franken', 'franchi', 'franco', 'francs?', 'franc',
  'chf', 'sfr\\.?', 'fr\\.?', 'eur', 'euros?', 'usd', 'gbp',
  'dollari', 'dollaro', 'dollars?', 'dollar', 'sterline', 'sterlina', 'pounds?', 'pfund', 'livres?', 'yen', 'rappen',
  'centesimi', 'cents?', 'centimes?',
].join('|');
/**
 * La SCALA di un importo («100k», «1,5 Mio.», «2 Mrd.», «2 million», «3 milliers», «5 mila»): UNA sola definizione,
 * valida in ENTRAMBE le posizioni della valuta («CHF 100k», «100k CHF», «\u20ac 1,5 Mio.», «100 Mio. CHF»), con o
 * senza spazio. Le lettere sono classi maiuscolo/minuscolo perche' i codici ISO si cercano senza il flag `i`. Un
 * importo con valuta non e' mai un conteggio, con o senza scala.
 */
const SCALE_WORDS = [
  'miliardi', 'miliardo', 'milioni', 'milione', 'mila', 'mille', 'mln', 'mio', 'mrd', 'mn', 'bn', 'tausend', 'millionen',
  'millions', 'million', 'milliards', 'milliard', 'milliers', 'millier', 'billions', 'billion', 'thousand', 'k', 'm',
].sort((a, b) => b.length - a.length);
const anyCase = (word) => word.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const SCALE_ALT = SCALE_WORDS.map(anyCase).join('|');
const SCALE = `(?:(?:${SCALE_ALT})(?![\\p{L}])\\.?\\s*(?:di\\s+)?)?`;
/** La scala PRIMA della valuta: puo' essere attaccata alla sigla («100kCHF»), la valuta che segue chiude la parola. */
const SCALE_BEFORE_CURRENCY = `(?:(?:${SCALE_ALT})\\.?\\s*(?:di\\s+)?)?`;
/** Il numero di un importo, con la scala se c'e' (`100`, `100k`, `100 k`, `2 million`, `1,5 Mio.`). */
const NUM = `${NUM_CORE}${SCALE}(?![\\p{L}\\d])`;
const ISO_ALT = ISO_4217_CODES.join('|');
/**
 * I codici ISO si cercano in maiuscolo (flag senza `i`: «all», «top», «try» sono parole): attaccati a un
 * numero sono sempre una valuta, in entrambi gli ordini.
 */
const CURRENCY_ISO_RX = new RegExp([
  `(?<![\\p{L}\\d])(?:${ISO_ALT})\\s*${NUM}`,
  `(?<![\\p{L}\\d])\\d[\\d.,'’]*\\s*${SCALE_BEFORE_CURRENCY}(?:${ISO_ALT})(?![\\p{L}\\d])`,
].join('|'), 'u');
/**
 * Simboli e parole, senza distinguere le maiuscole, in entrambi gli ordini (`12 Fr`, `Fr 12`, `Fr. 12.50`)
 * e la forma svizzera `12.–`. I confini di parola sono lookaround Unicode: «Fr» come venerdi' o Friburgo,
 * senza un numero attaccato, non e' un importo.
 */
const CURRENCY_OTHER_RX = new RegExp([
  `${CURRENCY_SYMBOL_CLASS}\\s*\\d`,
  `\\d[\\d.,'’]*\\s*${SCALE_BEFORE_CURRENCY}${CURRENCY_SYMBOL_CLASS}`,
  `(?<![\\p{L}])(?:${CURRENCY_WORDS})\\s*${NUM}`,
  `(?<![\\p{L}\\d])\\d[\\d.,'’]*\\s*${SCALE_BEFORE_CURRENCY}(?:${CURRENCY_WORDS})(?![\\p{L}])`,
  `(?<![\\p{L}\\d])\\d[\\d']*\\.\\s?[–—-](?![\\p{L}\\d])`,
].join('|'), 'iu');

/**
 * L'UNICO riconoscitore di importi in valuta del file: restituisce il primo importo trovato (la
 * stringa che combacia) o `null`. Ogni controllo di valuta passa da qui.
 *
 * @param {unknown} text
 * @returns {string | null}
 */
export function moneyAmount(text) {
  const value = String(text ?? '');
  const match = CURRENCY_ISO_RX.exec(value) || CURRENCY_OTHER_RX.exec(value);
  return match ? match[0].trim() : null;
}

export const hasCurrencyAmount = (text) => moneyAmount(text) !== null;

/** I testi dell'articolo da controllare, per lingua: titolo, estratto, body e FAQ. */
function articleTexts(content) {
  const out = [];
  if (!content || typeof content !== 'object') return out;
  for (const [locale, fields] of Object.entries(content)) {
    if (!fields || typeof fields !== 'object') continue;
    for (const [name, value] of Object.entries(fields)) {
      if (BODY_FIELD_RX.test(name) && typeof value === 'string') out.push({ locale, field: name, text: value });
      if (name === 'faq' && Array.isArray(value)) {
        value.forEach((pair, i) => {
          for (const k of ['q', 'a']) if (typeof pair?.[k] === 'string') out.push({ locale, field: `faq[${i}].${k}`, text: pair[k] });
        });
      }
    }
  }
  return out;
}

/** Campi di `content.<locale>` che sono identificatori, non testo pubblicato. */
const NON_TEXT_FIELD_RX = /^(?:id|slug|slugs|image|url|href|canonical|path)$/i;

/**
 * TUTTI i testi che l'articolo pubblica, per cifre e valute: contenuto (ogni
 * campo stringa per lingua, FAQ comprese), `seo.*` (anche per lingua),
 * `imageAlt` (stringa o per lingua) e meta locali. Le chiavi sono percorsi
 * leggibili per il rapporto delle violazioni.
 */
function publishedTexts(data) {
  const out = [...articleTexts(data?.content)];
  const seen = new Set(out.map((t) => `${t.locale}|${t.field}`));
  const push = (locale, field, text) => {
    if (typeof text !== 'string' || !text.trim() || seen.has(`${locale}|${field}`)) return;
    seen.add(`${locale}|${field}`);
    out.push({ locale, field, text });
  };
  for (const [locale, fields] of Object.entries(data?.content && typeof data.content === 'object' ? data.content : {})) {
    if (!fields || typeof fields !== 'object') continue;
    for (const [name, value] of Object.entries(fields)) if (!NON_TEXT_FIELD_RX.test(name)) push(locale, name, value);
  }
  const walk = (value, locale, field, depth = 0) => {
    if (typeof value === 'string') return push(locale, field, value);
    if (!value || typeof value !== 'object' || depth > 3) return;
    for (const [k, v] of Object.entries(value)) {
      if (NON_TEXT_FIELD_RX.test(k)) continue;
      const isLocale = /^(?:it|en|de|fr)$/.test(k);
      walk(v, isLocale ? k : locale, isLocale ? `${field}` : `${field}.${k}`, depth + 1);
    }
  };
  walk(data?.seo, 'it', 'seo');
  walk(data?.imageAlt, 'it', 'imageAlt');
  return out;
}

const LIST_MARKER_RX = /^\s*(?:[-*+]\s+)?\d{1,2}[.)]\s/;

/**
 * Il testo senza i bersagli dei link, gli URL e i marker d'elenco veri: 1-2 cifre
 * seguite da `.` o `)` e da uno spazio, in una riga contigua (saltando le righe
 * vuote) a un'altra riga con marker. `2030. Il cantone` (4 cifre) o un numero
 * isolato non sono marker e restano da controllare.
 */
function proseWithoutTargets(text) {
  const lines = String(text)
    .replace(/\]\([^)\s]*\)/g, ']')
    .replace(/https?:\/\/\S+/g, ' ')
    .split('\n');
  const isMarker = lines.map((l) => LIST_MARKER_RX.test(l));
  const neighbour = (i, step) => {
    for (let j = i + step; j >= 0 && j < lines.length; j += step) {
      if (lines[j].trim() === '') continue;
      return isMarker[j];
    }
    return false;
  };
  return lines.map((l, i) => (isMarker[i] && (neighbour(i, -1) || neighbour(i, 1)) ? l.replace(LIST_MARKER_RX, '') : l)).join('\n');
}

// ── Espressioni numeriche ────────────────────────────────────────────────────

const stripLeadingZeros = (digits) => digits.replace(/^0+(?=\d)/, '');

/** Componenti di date e orari (`2026-12-05`, `05.12.2026`, `09:00`): numeri interi separati, non decimali ne' intervalli. */
const DATE_TIME_RX = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}:\d{2}(?::\d{2})?/g;

/**
 * L'UNICA funzione che legge i numeri di un testo: restituisce le espressioni COMPLETE, normalizzate:
 * intero, decimale con `,` o `.`, migliaia con `'`, spazio o `.`/`,`, segno, `%` (anche staccato:
 * `12 %`) e intervallo (`12–15` -> `12-15`, con `%` valido per entrambi gli estremi). Il
 * separatore a tre cifre e' ambiguo: `1.234` e' migliaia in it/de/fr e decimale in en, `1,234` il contrario.
 * Qualunque altro separatore seguito da 1-2 o 4+ cifre e' decimale. Zeri non significativi tolti (`05` = `5`,
 * `12,50` = `12.5`). Date e orari danno i loro interi. Due numeri distinti restano due espressioni:
 * `12 annunci, 6 nuovi` -> `12`, `6`, mai `12.6`.
 *
 * @param {unknown} text
 * @param {string} [locale] `it` | `en` | `de` | `fr`
 * @returns {string[]}
 */
export function numericExpressions(text, locale = 'it') {
  return scanNumbers(text, locale).map((claim) => claim.value);
}

/**
 * Come `numericExpressions`, ma ogni espressione porta anche `after`: i caratteri che la seguono nel testo
 * (per leggerne l'unita' e la misura: «48 ore», «12 nuovi annunci») e `before`: quelli che la precedono (per leggere «nel 2026» o «Berna:»).
 * Le componenti di date e orari non hanno ne' `after` ne' `before`.
 *
 * @returns {Array<{ value: string, after: string, before: string }>}
 */
/** Quanto testo prima e dopo una cifra serve a leggerne l'unita' e la MISURA («48 ore», «12 nuovi annunci», «Berna: 5»). */
const CONTEXT_CHARS = 80;

function scanNumbers(text, locale = 'it') {
  const out = [];
  const thousandsSep = locale === 'en' ? ',' : '.';
  const value = String(text ?? '').replace(DATE_TIME_RX, (match) => {
    for (const part of match.match(/\d+/g)) out.push({ value: stripLeadingZeros(part), after: '', before: '' });
    return ' ';
  });

  const tokens = [];
  for (const m of value.matchAll(/\d+(?:[’'   .,]\d+)*/g)) {
    const chunk = m[0];
    const parts = chunk.split(/([’'   .,])/);
    let pos = m.index;
    let cur = { int: parts[0], dec: null, thousands: false, start: pos, end: pos + parts[0].length };
    const finish = () => tokens.push(cur);
    for (let k = 1; k < parts.length; k += 2) {
      const sep = parts[k];
      const next = parts[k + 1];
      const spaceLike = !'.,'.includes(sep);
      const groupOk = !cur.int.startsWith('0') && (cur.thousands || cur.int.length <= 3);
      let extended = false;
      if (cur.dec === null) {
        if (spaceLike) {
          if (next.length === 3 && groupOk) { cur.int += next; cur.thousands = true; extended = true; }
        } else if (next.length === 3 && sep === thousandsSep && groupOk) {
          cur.int += next; cur.thousands = true; extended = true;
        } else {
          cur.dec = next; extended = true;
        }
      }
      if (extended) {
        cur.end += sep.length + next.length;
      } else {
        finish();
        const start = cur.end + sep.length;
        cur = { int: next, dec: null, thousands: false, start, end: start + next.length };
      }
    }
    finish();
  }

  const rendered = tokens.map((t) => {
    let sign = '';
    const before = value[t.start - 1];
    if ((before === '-' || before === '−' || before === '+') && (t.start - 1 === 0 || /[\s(]/.test(value[t.start - 2]))) {
      sign = before === '+' ? '+' : '-';
    }
    let end = t.end;
    let percent = false;
    const pct = /^\s*%/.exec(value.slice(end));
    if (pct) { percent = true; end += pct[0].length; }
    const dec = t.dec === null ? '' : t.dec.replace(/0+$/, '');
    const number = `${sign}${stripLeadingZeros(t.int)}${dec ? `.${dec}` : ''}`;
    return { number, percent, start: t.start - (sign ? 1 : 0), end, signed: Boolean(sign) };
  });

  for (let i = 0; i < rendered.length; i++) {
    const a = rendered[i];
    const b = rendered[i + 1];
    if (b && !b.signed && /^\s*[–—-]\s*$/.test(value.slice(a.end, b.start))) {
      const unit = a.percent || b.percent ? '%' : '';
      out.push({ value: `${a.number}-${b.number}${unit}`, after: value.slice(b.end, b.end + CONTEXT_CHARS), before: value.slice(Math.max(0, a.start - CONTEXT_CHARS), a.start) });
      i += 1;
    } else {
      out.push({ value: `${a.number}${a.percent ? '%' : ''}`, after: value.slice(a.end, a.end + CONTEXT_CHARS), before: value.slice(Math.max(0, a.start - CONTEXT_CHARS), a.start) });
    }
  }
  return out;
}

// ── Numerali in lettere ──────────────────────────────────────────────────────

/*
 * Un numerale scritto in lettere che indica una quantita' e' un conteggio come uno in cifre: «twelve new jobs» e
 * «12 new jobs» sono lo stesso fatto e hanno lo stesso controllo. `spellNumerals` li riconosce nelle quattro lingue e li
 * RISCRIVE in cifre (` 12 `) PRIMA di date e numeri: da li' in poi la misura, l'unita' («due settimane») e le date
 * («dodici dicembre») seguono le regole di sempre.
 *   - riconosciuti: zero e 2-100 (it due..cento, en two..hundred, de zwei..hundert, fr deux..cent), mille/thousand/
 *     tausend, e le composizioni semplici: it `ventuno`, `duecento`, `tremila`, `duemilacinquecento`; en `twenty-one`,
 *     `two hundred and five`, `two thousand`; de `einundzwanzig`, `zweihundert`, `zweitausend`; fr `vingt et un`,
 *     `quatre-vingt-dix`, `deux cents`, `deux mille`;
 *   - mai «uno / un / una / one / ein / eine / une» da soli: sono articoli indeterminativi (un valore 1 non e'
 *     riportato); solo i numerali da 2 in su e «zero»;
 *   - «sei» (it) e «neuf» (fr) sono anche parole comuni («tu sei», «neuf» = nuovo): contano solo se seguiti da un nome di
 *     annuncio o da un'unita' di durata; «per cento», «pour cent», «per cent» non sono il numero 100;
 *   - i testi della fonte (titoli, datori, comuni, professioni) restano com'e': non sono prosa dell'articolo.
 */
const foldWord = (word) => foldText(word).replace(/ß/g, 'ss');
const NUMERAL_LEX = new Map();
const lexAdd = (words, value, mag = 0) => { for (const w of words.split(' ')) NUMERAL_LEX.set(w, { value, mag }); };
const lexSeries = (text, from = 2) => text.split(' ').forEach((w, i) => lexAdd(w, i + from));
const lexTens = (text) => text.split(' ').forEach((w, i) => lexAdd(w, 20 + i * 10));
lexSeries('two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen');
lexTens('twenty thirty forty fifty sixty seventy eighty ninety');
lexAdd('hundred', 100, 100); lexAdd('thousand', 1000, 1000); lexAdd('zero', 0); lexAdd('one', 1);
lexSeries('deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize');
lexAdd('vingt vingts', 20); lexAdd('trente', 30); lexAdd('quarante', 40); lexAdd('cinquante', 50); lexAdd('soixante', 60);
lexAdd('cent cents', 100, 100); lexAdd('une', 1);
// it e de: le parole intere sono anche i PEZZI delle parole composte (`ventitre`, `einundzwanzig`).
const COMPOUND_PIECES = new Map();
const pieceAdd = (map, words, value, mag = 0) => { for (const w of words.split(' ')) { map.set(w, { value, mag }); NUMERAL_LEX.set(w, { value, mag }); } };
const pieceSeries = (map, text, from = 2) => text.split(' ').forEach((w, i) => pieceAdd(map, w, i + from));
const pieceTens = (map, text) => text.split(' ').forEach((w, i) => pieceAdd(map, w, 20 + i * 10));
pieceSeries(COMPOUND_PIECES, 'due tre quattro cinque sei sette otto nove dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove');
pieceTens(COMPOUND_PIECES, 'venti trenta quaranta cinquanta sessanta settanta ottanta novanta');
pieceAdd(COMPOUND_PIECES, 'cento', 100, 100); pieceAdd(COMPOUND_PIECES, 'mille mila', 1000, 1000); pieceAdd(COMPOUND_PIECES, 'uno un una', 1);
pieceSeries(COMPOUND_PIECES, 'zwei drei vier funf sechs sieben acht neun zehn elf zwolf dreizehn vierzehn funfzehn sechzehn siebzehn achtzehn neunzehn');
pieceTens(COMPOUND_PIECES, 'zwanzig dreissig vierzig funfzig sechzig siebzig achtzig neunzig');
pieceAdd(COMPOUND_PIECES, 'hundert', 100, 100); pieceAdd(COMPOUND_PIECES, 'tausend', 1000, 1000); pieceAdd(COMPOUND_PIECES, 'ein eins eine', 1); pieceAdd(COMPOUND_PIECES, 'null', 0);
// Forme elise dell'italiano davanti a «uno» e «otto»: vent-uno, trent-otto.
for (const [word, value] of [['vent', 20], ['trent', 30], ['quarant', 40], ['cinquant', 50], ['sessant', 60], ['settant', 70], ['ottant', 80], ['novant', 90]]) COMPOUND_PIECES.set(word, { value, mag: 0 });
COMPOUND_PIECES.set('und', { value: 0, mag: 0, und: true });
const COMPOUND_PIECE_LIST = [...COMPOUND_PIECES.keys()].sort((a, b) => b.length - a.length);
// Parole di numerale che sono anche parole comuni: contano solo davanti a un nome di annuncio o a un'unita' di durata.
const NUMERAL_AMBIGUOUS = new Set(['sei', 'neuf']);

/** Scompone una parola in pezzi di numerale (it, de), con la scomposizione piu' lunga per prima; `null` se non lo e'. */
function decomposeNumeral(word) {
  const memo = new Map();
  const walk = (from) => {
    if (from === word.length) return [];
    if (memo.has(from)) return memo.get(from);
    let found = null;
    for (const piece of COMPOUND_PIECE_LIST) {
      if (!word.startsWith(piece, from)) continue;
      const rest = walk(from + piece.length);
      if (rest) { found = [piece, ...rest]; break; }
    }
    memo.set(from, found);
    return found;
  };
  return walk(0);
}

/** Valore di una successione di token `{ value, mag }` (somma, moltiplicatori di centinaia e migliaia). */
function evalNumeralTokens(tokens) {
  let total = 0;
  let chunk = 0;
  for (const t of tokens) {
    if (t.mag === 100) chunk = (chunk || 1) * 100;
    else if (t.mag === 1000) { total += (chunk || 1) * 1000; chunk = 0; } else chunk += t.value;
  }
  return total + chunk;
}

/** Il numerale di una parola (gia' normalizzata): `{ value, mag, compound }` o `null`. */
function numeralOfWord(word) {
  const direct = NUMERAL_LEX.get(word);
  if (direct) return { ...direct, compound: false };
  if (word.length < 6) return null;
  const pieces = decomposeNumeral(word);
  if (!pieces || pieces.length < 2) return null;
  // Tedesco: «einundzwanzig» = ein + und + zwanzig, cioe' zwanzig + ein. Un «und» che non lega unita' e decina non e' un numerale.
  const ordered = [];
  for (let i = 0; i < pieces.length; i += 1) {
    if (pieces[i] === 'und') return null;
    const joined = pieces[i + 1] === 'und' && pieces[i + 2] && COMPOUND_PIECES.get(pieces[i + 2]).value >= 20 && COMPOUND_PIECES.get(pieces[i]).value < 10;
    if (joined) { ordered.push(pieces[i + 2], pieces[i]); i += 2; } else ordered.push(pieces[i]);
  }
  return { value: evalNumeralTokens(ordered.map((p) => COMPOUND_PIECES.get(p))), mag: 0, compound: true };
}

/** Il numerale `next` continua quello gia' letto? («twenty one», «two hundred», «due mila», «soixante dix», «hundred five») */
function numeralContinues(run, next) {
  const last = run[run.length - 1];
  const sum = evalNumeralTokens(run);
  if (next.mag === 100) return !last.mag && sum >= 1 && sum < 100;
  if (next.mag === 1000) return sum >= 1 && sum < 1000 && last.mag !== 1000;
  if (last.mag === 100) return next.value < 100;
  if (last.mag === 1000) return next.value < 1000;
  if (last.compound || next.compound) return false;
  if (last.value >= 20 && last.value < 100 && last.value % 10 === 0) {
    return (next.value >= 1 && next.value <= 9) || ((last.value === 60 || last.value === 80) && next.value >= 10 && next.value <= 19);
  }
  return last.value === 10 && next.value >= 7 && next.value <= 9;
}

/**
 * Riscrive in cifre i numerali in lettere (>= 2, e zero) del testo, nelle quattro lingue; vedi sopra. Le parti di
 * `protectedPhrases` (testi della fonte) non si toccano.
 *
 * @param {unknown} text
 * @param {string[]} [protectedPhrases]
 * @returns {string}
 */
export function spellNumerals(text, protectedPhrases = []) {
  const value = String(text ?? '');
  const spans = [];
  for (const phrase of protectedPhrases) {
    if (!phrase) continue;
    for (let at = value.indexOf(phrase); at !== -1; at = value.indexOf(phrase, at + phrase.length)) spans.push([at, at + phrase.length]);
  }
  const isProtected = (w) => spans.some(([a, b]) => w.start < b && w.end > a);
  const words = [...value.matchAll(/[\p{L}]+/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length, word: foldWord(m[0]) }));
  const quantityAhead = (index) => words.slice(index + 1, index + 4)
    .some((w) => COUNT_NOUN_RX.test(w.word) || HOUR_UNIT_RX.test(w.word) || DAY_UNIT_RX.test(w.word) || WEEK_UNIT_RX.test(w.word));
  const gapOf = (a, b) => value.slice(words[a].end, words[b].start);
  const replacements = [];
  for (let i = 0; i < words.length; i += 1) {
    const first = isProtected(words[i]) ? null : numeralOfWord(words[i].word);
    if (!first) continue;
    const run = [first];
    let last = i;
    for (;;) {
      const at = last + 1;
      if (at >= words.length || isProtected(words[at])) break;
      // «one hundred and five», «vingt et un»: il «and»/«et» non e' un numerale, il numerale e' la parola dopo.
      const joiner = (words[at].word === 'and' || words[at].word === 'et') && at + 1 < words.length && /^[\s-]+$/.test(gapOf(last, at)) ? words[at].word : null;
      const nextAt = joiner ? at + 1 : at;
      if (!/^[\s-]+$/.test(gapOf(joiner ? at : last, nextAt))) break;
      const next = isProtected(words[nextAt]) ? null : numeralOfWord(words[nextAt].word);
      if (!next) break;
      const prev = run[run.length - 1];
      let joins;
      if (joiner === 'and') joins = prev.mag > 0 && next.value < 100 && !next.mag;
      else if (joiner === 'et') joins = prev.value >= 20 && prev.value <= 60 && (next.value === 1 || next.value === 11);
      else if (run.length === 1 && words[i].word === 'quatre' && /^vingts?$/.test(words[nextAt].word)) { run[0] = { value: 80, mag: 0, compound: false }; last = nextAt; continue; } else joins = numeralContinues(run, next);
      if (!joins) break;
      run.push(next);
      last = nextAt;
    }
    const sole = run.length === 1;
    const word = words[i].word;
    const number = evalNumeralTokens(run);
    const skip = (sole && (word === 'mila' || word === 'cents'))
      || (sole && first.mag === 100 && /^(?:per|pour)$/.test(words[i - 1]?.word ?? ''))
      || (first.mag === 100 && /^(?:per|pour)$/.test(words[last + 1]?.word ?? '') && /^cent[o]?$/.test(words[last + 2]?.word ?? ''))
      || (sole && NUMERAL_AMBIGUOUS.has(word) && !quantityAhead(i))
      || number === 1
      || (number === 0 && !(sole && (word === 'zero' || word === 'null')));
    if (!skip) replacements.push([words[i].start, words[last].end, ` ${number} `]);
    i = last;
  }
  let out = '';
  let cursor = 0;
  for (const [start, end, digits] of replacements) {
    out += value.slice(cursor, start) + digits;
    cursor = end;
  }
  return out + value.slice(cursor);
}

// ── I fatti numerici del SOURCE CONTENT ──────────────────────────────────────

const intOf = (digits) => stripLeadingZeros(String(digits));

/**
 * I FATTI NUMERICI del formato, letti dalle sole righe-dato del SOURCE CONTENT (le stesse che
 * `buildJobsFormatSourceContent` scrive dal digest), ciascuno col suo tipo:
 *   - `counts`: l'UNIONE dei conteggi di annunci (nuovi, di agenzia, mostrati, per comune, professione, datore, crescita):
 *     serve solo a sapere se una cifra e' un conteggio qualunque. Una cifra dell'articolo si confronta con la MISURA CHE
 *     NOMINA, non con l'unione: per questo ci sono i conteggi TIPIZZATI in `typed`;
 *   - `typed`: i conteggi per misura. `direct` (annunci nuovi di datori diretti: la misura di «nuovi annunci», e il totale
 *     «su N» del comune dominante), `agency` (nuovi di agenzie), `shown` (mostrati nell'elenco), `byName` (nome folded ->
 *     `{ name, values }`: i conteggi di quel comune, professione o datore, compreso il confronto «N contro M» della
 *     crescita). Il dato non dichiara un totale diretti + agenzie: non e' un fatto e non e' in nessuna misura;
 *   - `hours`, `days`, `weeks`: le DURATE dichiarate dal dato, ciascuna nella sua unita': la finestra osservata
 *     (in ore, e in giorni se e' un multiplo di 24) e i giorni del confronto di crescita con il periodo che
 *     coprono insieme (7 + 7 = 14 giorni); ogni durata e' convertita solo in unita' intere («168 ore» = 7 giorni
 *     = 1 settimana, «14 giorni» = 2 settimane). Altre durate non sono fatti;
 *   - `years`: gli anni delle date del dato (la data della run e quelle degli annunci);
 *   - `dates` (`YYYY-MM-DD`) e `times` (`HH:MM`): le sole date e ore indicate dal dato;
 *   - `names`: i nomi (titoli, datori, comuni, professioni) che contengono una cifra;
 *   - `phrases`: TUTTI i testi della fonte (anche senza cifre): i numerali in lettere dentro un titolo («Fachmann, zwei Jahre»)
 *     sono del dato, non prosa dell'articolo, e `spellNumerals` non li tocca.
 * Le cifre del TESTO della fonte che non sono fatti (indici dell'elenco, componenti di date, parti di nomi)
 * non ne fanno parte: una cifra dell'articolo e' ammessa solo se e' un fatto del suo tipo, o se sta dentro una
 * data o un nome della fonte scritti per intero.
 *
 * @param {string} source
 * @returns {{ counts: Set<string>, typed: { direct: Set<string>, agency: Set<string>, shown: Set<string>, byName: Map<string, { name: string, values: Set<string> }> }, hours: Set<string>, days: Set<string>, weeks: Set<string>, years: Set<string>, dates: Set<string>, times: Set<string>, names: string[] }}
 */
export function jobsFormatFacts(source) {
  const text = String(source ?? '');
  const counts = new Set();
  const hours = new Set();
  const days = new Set();
  const weeks = new Set();
  const dates = new Set();
  const times = new Set();
  const names = new Set();
  const phrases = new Set();
  const typed = { direct: new Set(), agency: new Set(), shown: new Set(), byName: new Map() };
  const addCount = (n, measure = null) => {
    if (n === undefined) return;
    counts.add(intOf(n));
    if (typeof measure === 'string') typed[measure].add(intOf(n));
  };
  // Conteggio di un comune, di una professione o di un datore: la misura e' il suo nome.
  const addNamed = (name, ...values) => {
    const key = foldText(name);
    if (!key) return;
    const entry = typed.byName.get(key) || { name, values: new Set() };
    for (const v of values) { counts.add(intOf(v)); entry.values.add(intOf(v)); }
    typed.byName.set(key, entry);
  };
  // `names`: i nomi con una cifra (da togliere dal testo per intero); `phrases`: ogni testo della fonte (titoli, datori, comuni, professioni).
  const addName = (name) => {
    if (typeof name !== 'string' || !name) return;
    phrases.add(name);
    if (/\d/.test(name)) names.add(name);
  };
  const addTime = (hh, mm) => times.add(`${String(hh).padStart(2, '0')}:${mm}`);
  const first = (rx) => rx.exec(text);

  addCount(first(/^Annunci nuovi di datori diretti[^:\n]*: (\d+)$/m)?.[1], 'direct');
  addCount(first(/^Annunci nuovi di agenzie[^:\n]*: (\d+)$/m)?.[1], 'agency');
  addCount(first(/^Annunci mostrati nell'elenco: (\d+)$/m)?.[1], 'shown');
  addCount(first(/^ELENCO ANNUNCI \((\d+)\):$/m)?.[1], 'shown');
  const leader = first(/^- Professione piu' presente [^:\n]*: (.+), (\d+) annunci\.$/m);
  if (leader) { addName(leader[1]); addNamed(leader[1], leader[2]); }

  const dominant = first(/^- Comune dominante: (.+), con (\d+) annunci nuovi su (\d+)\.$/m);
  if (dominant) { addName(dominant[1]); addNamed(dominant[1], dominant[2]); addCount(dominant[3], 'direct'); }
  const noDominant = first(/^- Nessun comune domina: i piu' presenti sono (.*)\.$/m);
  if (noDominant) {
    for (const m of noDominant[1].matchAll(/(?:^|, )(.+?) \((\d+)\)(?=, |$)/g)) { addName(m[1]); addNamed(m[1], m[2]); }
  }
  for (const m of text.matchAll(/^ {2}- (.+): (\d+) contro (\d+)$/gm)) { addName(m[1]); addNamed(m[1], m[2], m[3]); }
  for (const m of text.matchAll(/^ {2}- (.+): (\d+) (?:annuncio|annunci)$/gm)) { addName(m[1]); addNamed(m[1], m[2]); }
  const trend = first(/^- Professioni in crescita rispetto alla settimana prima \(annunci ancora attivi comparsi negli ultimi (\d+) giorni contro i (\d+) precedenti\):$/m);

  const read = first(/^Dato: .* letto il (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) \(UTC\)$/m);
  if (read) { dates.add(read[1]); addTime(read[2], read[3]); }
  const period = first(/^Periodo osservato: dal (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) al (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) \(UTC\), circa (\d+) ore$/m);
  if (period) {
    dates.add(period[1]); addTime(period[2], period[3]);
    dates.add(period[4]); addTime(period[5], period[6]);
    hours.add(intOf(period[7]));
  }
  // L'elenco: `N. titolo | Datore: x | Comune: y | Comparso il: data | Link: /percorso`. I campi si leggono
  // dalla coda (il titolo puo' contenere a sua volta un separatore).
  for (const m of text.matchAll(/^\d+\. (.+) \| Datore: (.+) \| Comune: (.+) \| Comparso il: (\d{4}-\d{2}-\d{2}) \| Link: \/\S+$/gm)) {
    addName(m[1]); addName(m[2]); addName(m[3]);
    dates.add(m[4]);
  }

  // Le durate dichiarate (in giorni, per le conversioni): la finestra e i periodi del confronto di crescita,
  // piu' il periodo che coprono insieme. Convertite solo quando il risultato e' un intero.
  const spanDays = new Set();
  if (period && Number(period[7]) % 24 === 0) spanDays.add(Number(period[7]) / 24);
  const trendDays = trend ? [Number(trend[1]), Number(trend[2])] : [];
  for (const d of trendDays) spanDays.add(d);
  if (trendDays.length) spanDays.add(trendDays[0] + trendDays[1]);
  for (const d of spanDays) {
    days.add(String(d));
    hours.add(String(d * 24));
    if (d % 7 === 0) weeks.add(String(d / 7));
  }
  const years = new Set([...dates].map((iso) => String(Number(iso.slice(0, 4)))));
  return { counts, typed, phrases: [...phrases].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)), hours, days, weeks, years, dates, times, names: [...names].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)) };
}

// Nomi interi e abbreviati dei mesi in it, en, de, fr, con e senza accento (la chiave di confronto e' `foldText`).
const MONTH_NAMES = {
  1: ['gennaio', 'gen', 'january', 'jan', 'januar', 'jänner', 'janner', 'jän', 'janvier', 'janv'],
  2: ['febbraio', 'feb', 'february', 'februar', 'février', 'fevrier', 'févr', 'fevr'],
  3: ['marzo', 'mar', 'march', 'märz', 'marz', 'mär', 'mrz', 'mars'],
  4: ['aprile', 'apr', 'april', 'avril', 'avr'],
  5: ['maggio', 'mag', 'may', 'mai'],
  6: ['giugno', 'giu', 'june', 'jun', 'juni', 'juin'],
  7: ['luglio', 'lug', 'july', 'jul', 'juli', 'juillet', 'juil'],
  8: ['agosto', 'ago', 'august', 'aug', 'août', 'aout'],
  9: ['settembre', 'set', 'september', 'sep', 'sept', 'septembre'],
  10: ['ottobre', 'ott', 'october', 'oct', 'oktober', 'okt', 'octobre'],
  11: ['novembre', 'nov', 'november'],
  12: ['dicembre', 'dic', 'december', 'dec', 'dezember', 'dez', 'décembre', 'decembre', 'déc'],
};
const MONTH_BY_NAME = new Map(Object.entries(MONTH_NAMES).flatMap(([n, names]) => names.map((name) => [foldText(name), Number(n)])));
const MONTH_ALT = Object.values(MONTH_NAMES).flat()
  .sort((a, b) => b.length - a.length)
  .join('|');
const DAY_SUFFIX = '(?:\\.|º|°|er|st|nd|rd|th)?';
const TEXT_DATE_DMY_RX = new RegExp(
  `(?<![\\d.,/-])(?:(\\d{1,2})${DAY_SUFFIX}\\s*(?:-|–|—|al|bis|au|to|and|e|et)\\s+)?(\\d{1,2})${DAY_SUFFIX}\\s+(?:of\\s+|di\\s+|de\\s+)?(${MONTH_ALT})(?![\\p{L}])\\.?(?:,?\\s+(\\d{4})(?!\\d))?`,
  'giu',
);
const TEXT_DATE_MDY_RX = new RegExp(`(?<![\\p{L}])(${MONTH_ALT})(?![\\p{L}])\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, 'giu');
const ISO_DATE_RX = /(?<![\d.,/-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\d])/g;
const SLASH_DATE_RX = /(?<![\d.,/-])(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?![\d])/g;
/** Giorno e mese con il punto finale e senza anno (`12.12.`): la forma breve tedesca. */
const SHORT_DATE_RX = /(?<![\d.,/-])(\d{1,2})\.(\d{1,2})\.(?![\d])/g;
const CLOCK_RX = /(?<![\d.,:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\d:])/g;

const monthNumber = (name) => MONTH_BY_NAME.get(foldText(name));
const isDayMonth = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31;

/**
 * L'UNICO tokenizzatore di date del guard. Riconosce OGNI espressione che ha forma di data, sia che il dato la
 * indichi sia che no: ISO (`2026-12-05`), numeriche (`05.12.2026`, `05/12/26`, in inglese anche mese/giorno),
 * brevi (`12.12.`) e testuali nelle quattro lingue (giorno con mese per esteso o abbreviato, con o senza anno,
 * suffissi `.`, `º`, `er`, `th`, intervalli «4-5 dicembre», «dal 12 al 15 dic.», e mese-giorno «December 12»).
 * Il riconoscimento viene PRIMA di quello dei numeri e le espressioni sono atomiche: le loro cifre non arrivano
 * mai all'estrattore dei numeri. Non decide se una data e' ammessa: lo fa `isKnownDate` contro i fatti.
 * Con letture ambigue (`12/05/2026` in inglese) restituisce tutti i candidati.
 *
 * @returns {Array<{ start: number, end: number, text: string, candidates: Array<{ y: number | null, m: number, d: number, from?: number }> }>}
 */
function scanDates(text, locale = 'it') {
  const value = String(text ?? '');
  const found = [];
  const add = (match, candidates) => {
    if (candidates.length) found.push({ start: match.index, end: match.index + match[0].length, text: match[0].trim(), candidates });
  };
  for (const m of value.matchAll(ISO_DATE_RX)) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    add(m, isDayMonth(mo, d) ? [{ y, m: mo, d }] : []);
  }
  // `05.12.2026` e `05/12/2026` sono giorno-mese-anno; solo in inglese `12/05/2026` puo' essere mese-giorno.
  for (const m of value.matchAll(SLASH_DATE_RX)) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const candidates = [];
    if (isDayMonth(b, a)) candidates.push({ y, m: b, d: a });
    if (locale === 'en' && m[0].includes('/') && isDayMonth(a, b)) candidates.push({ y, m: a, d: b });
    add(m, candidates);
  }
  for (const m of value.matchAll(SHORT_DATE_RX)) {
    const [d, mo] = [Number(m[1]), Number(m[2])];
    add(m, isDayMonth(mo, d) ? [{ y: null, m: mo, d }] : []);
  }
  for (const m of value.matchAll(TEXT_DATE_DMY_RX)) {
    const month = monthNumber(m[3]);
    const [from, d] = [m[1] === undefined ? undefined : Number(m[1]), Number(m[2])];
    const y = m[4] === undefined ? null : Number(m[4]);
    add(m, month && isDayMonth(month, d) && (from === undefined || isDayMonth(month, from)) ? [{ y, m: month, d, ...(from === undefined ? {} : { from }) }] : []);
  }
  for (const m of value.matchAll(TEXT_DATE_MDY_RX)) {
    const month = monthNumber(m[1]);
    const d = Number(m[2]);
    add(m, month && isDayMonth(month, d) ? [{ y: m[3] === undefined ? null : Number(m[3]), m: month, d }] : []);
  }
  // Espressioni sovrapposte (`5 dicembre 2026` e `dicembre 20`): vince la piu' a sinistra, poi la piu' lunga.
  found.sort((x, y) => x.start - y.start || (y.end - y.start) - (x.end - x.start));
  const out = [];
  let end = -1;
  for (const f of found) {
    if (f.start < end) continue;
    out.push(f);
    end = f.end;
  }
  return out;
}

/** Una data riconosciuta passa solo se il dato indica quel giorno e mese (e quell'anno, se lo scrive; ogni estremo di un intervallo). */
function isKnownDate(date, facts) {
  const has = (m, d, y) => [...facts.dates].some((iso) => {
    const [yy, mm, dd] = iso.split('-').map(Number);
    return mm === m && dd === d && (y === null || yy === y);
  });
  return date.candidates.some((c) => has(c.m, c.d, c.y) && (c.from === undefined || has(c.m, c.from, c.y)));
}

/**
 * Separa le date dal resto del testo: TUTTE le date riconosciute da `scanDates` escono dal testo (le loro cifre
 * non sono numeri), quelle che il dato non indica sono restituite in `unknown`. Gli orari indicati dal dato
 * (`9:00`) escono dal testo; un orario che il dato non indica resta e le sue componenti sono rifiutate come numeri.
 */
function splitDates(text, facts, locale = 'it') {
  const { times } = facts;
  const value = String(text);
  let rest = '';
  let cursor = 0;
  const unknown = [];
  for (const date of scanDates(value, locale)) {
    rest += `${value.slice(cursor, date.start)} `;
    cursor = date.end;
    if (!isKnownDate(date, facts)) unknown.push(date.text);
  }
  rest += value.slice(cursor);
  rest = rest.replace(CLOCK_RX, (all, hh, mm, ss) => (times.has(`${hh.padStart(2, '0')}:${mm}`) && (ss === undefined || ss === '00') ? ' ' : all));
  return { rest, unknown: [...new Set(unknown)] };
}

/** Toglie dal testo i nomi della fonte che contengono una cifra («Bau 2000 AG», «Elettricista 80-100%»), per intero. */
function withoutSourceNames(text, facts) {
  let out = String(text);
  for (const name of facts.names) out = out.split(name).join(' ');
  return out;
}

const HOUR_UNIT_RX = /^[\s-]*(?:ore|ora|h|std|stunden?|hours?|heures?)(?![\p{L}])/iu;
const DAY_UNIT_RX = /^[\s-]*(?:giorni|giorno|tage|tagen|tag|days?|jours?)(?![\p{L}])/iu;
const WEEK_UNIT_RX = /^[\s-]*(?:settimane|settimana|wochen|woche|weeks?|semaines?)(?![\p{L}])/iu;
// «nel 2026», «dal 2026», «im Jahr 2026», «in 2026», «since 2026», «l'anno 2026», «en 2026», «depuis 2026».
const YEAR_CONTEXT_RX = /(?:^|[\s(])(?:nel|nell|del|dell|dal|dall|al|all|il|l|in|im|en|de|du|dans|depuis|dès|since|seit|von|ab|bis|until|by|for|fino al|entro il|per il|jusqu'en|fin|anno|year|jahr|jahres|année|annee|an)['’]?\s*(?:(?:anno|year|jahr|année|annee)\s+)?$/iu;

/**
 * Le cifre dell'articolo che non sono un fatto del SOURCE CONTENT, secondo la loro unita': seguite da «ore» (o
 * hours, Stunden, heures) devono essere una durata in ore del dato; da «giorni» (days, Tage, jours) una durata in
 * giorni; da «settimane» (weeks, Wochen, semaines) una durata in settimane (le durate del dato, convertite solo in
 * unita' intere: vedi `jobsFormatFacts`). Un numero di 4 cifre senza unita' e' ammesso come ANNO se e' l'anno di una
 * data del dato e sta dopo una preposizione o la parola anno («nel 2026»; «nel 2025» con dati del 2026 e «2026 annunci»
 * no). Ogni altra cifra e' un conteggio e deve essere uno dei conteggi del dato. Percentuali, decimali, intervalli e
 * valori con segno non sono mai fatti del formato. Le date (anche quelle non nel dato) sono tolte PRIMA da `scanDates`:
 * le loro cifre non sono mai conteggi (una data non ammessa e' rifiutata da `datesNotInFacts`).
 */
/**
 * Il testo che i controlli leggono: senza bersagli dei link, senza i nomi della fonte con cifre, con i numerali in lettere
 * riscritti in cifre (`spellNumerals`: «twelve» e' 12 come «12»). UNA sola preparazione per numeri e date.
 */
function preparedProse(text, facts) {
  return spellNumerals(withoutSourceNames(proseWithoutTargets(text), facts), facts.phrases);
}

export function numbersNotInFacts(text, locale, facts) {
  const cleaned = splitDates(preparedProse(text, facts), facts, locale).rest;
  const stray = [];
  for (const { value, after, before } of scanNumbers(cleaned, locale)) {
    let ok;
    if (HOUR_UNIT_RX.test(after)) ok = facts.hours.has(value);
    else if (DAY_UNIT_RX.test(after)) ok = facts.days.has(value);
    else if (WEEK_UNIT_RX.test(after)) ok = facts.weeks.has(value);
    else if (/^\d{4}$/.test(value) && facts.years.has(value) && YEAR_CONTEXT_RX.test(before)) ok = true;
    else ok = facts.counts.has(value) && countMeasureVerdict(value, after, before, facts).ok;
    if (!ok) stray.push(value);
  }
  return [...new Set(stray)];
}

/**
 * Le date dell'articolo che non sono quelle del dato: ogni espressione con forma di data (`scanDates`: «12 dicembre»,
 * «dal 12 dic.», «December 12», «12. Dezember», `12.03.2026`...) deve essere una data indicata dal SOURCE CONTENT, altrimenti
 * e' una data inventata. Complementare a `numbersNotInFacts`, che non vede mai le cifre di una data (ne' ammessa ne' no).
 *
 * @returns {string[]} le date trovate, come scritte nel testo
 */
export function datesNotInFacts(text, locale, facts) {
  return splitDates(preparedProse(text, facts), facts, locale).unknown;
}

// ── La MISURA di una cifra-conteggio ─────────────────────────────────────────

/*
 * Un conteggio dell'articolo e' vero solo nella SUA misura: «8 nuovi annunci» con 12 nuovi e 8 in elenco e' falso
 * anche se 8 e' un conteggio del dato. La misura si legge dalle parole vicine alla cifra (it, en, de, fr), sul testo
 * normalizzato con `foldText` (minuscolo, senza accenti):
 *   - `shown`: in elenco, nell'elenco, mostrati, elencati, shown, listed, in the list, angezeigt, aufgelistet, in der
 *     Liste, affichees, dans la liste;
 *   - `agency`: di agenzie, agency, Agentur, agences, collocamento, interinale, Zeitarbeit...;
 *   - `direct`: nuovi, diretti, new, direct, neue, direkte, nouveaux, directs, appena pubblicati...;
 *   - un NOME del dato (comune, professione, datore) subito prima o dopo la cifra: «Berna: 5», «5 annunci a Berna»,
 *     «Berna (5)», «a Berna 5 annunci», esclusi i nomi preceduti da «cantone/canton/Kanton».
 * Precedenza: nome > elenco > agenzia > nuovi/diretti. Le parole dopo la cifra valgono prima di quelle prima, e dopo la
 * cifra si legge solo il suo sintagma («12 nuovi annunci», «8 annunci in elenco», «8 offres dans la liste»), non il
 * resto della frase: «su 12 nuovi annunci ne mostriamo 8» da' 12 = nuovi e 8 = elenco.
 */
const COUNT_NOUN_RX = /^(?:annunc\w*|offert\w*|post[io]|posizion\w*|inserzion\w*|vacanz\w*|jobs?|ads?|listings?|vacanc\w*|openings?|positions?|stellen\w*|stelle|inserate|angebote?\w*|annonces?|offres?|postes?|emplois?)$/;
const COUNT_SHOWN_RX = /^(?:elenc\w*|lista|liste|list|listed|listee\w*|mostr\w*|riportat\w*|shown|showing|displayed|angezeigt\w*|aufgelistet\w*|gelistet\w*|affich\w*|repertori\w*)$/;
const COUNT_AGENCY_RX = /^(?:agenzi\w*|agenc\w*|agentur\w*|personalvermittl\w*|collocament\w*|placement\w*|staffing|temporan\w*|interinal\w*|zeitarbeit\w*|interim\w*)$/;
const COUNT_DIRECT_RX = /^(?:dirett\w*|direct\w*|direkt\w*|nuov\w*|new|neu\w*|nouv\w*|appena|just|frisch\w*|recent\w*)$/;
const COUNT_PREP_RX = /^(?:in|nel|nell|nella|nello|nei|negli|nelle|di|d|da|del|dei|della|delle|degli|dello|dall|dalla|dalle|dai|a|ad|al|alla|allo|tra|fra|su|at|from|of|by|on|among|within|im|aus|von|bei|an|am|der|den|dem|mit|dans|de|des|du|au|aux|chez|par|en|sur|avec)$/;
const CANTON_WORD_BEFORE_RX = /(?:cantone|canton|kanton|kt|cantons?)(?:\s+(?:di|del|de|du|of|von|d))?\s*$/;
const escapeRx = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Le parole dopo la cifra che ne formano il sintagma: modificatori, nome, poi aggettivi o «prep + 2 parole». */
function countPhraseAfter(after) {
  const segment = foldText(String(after).split(/[,;:.()[\]!?\n\d]/u)[0]);
  const tokens = segment.match(/[\p{L}]+/gu) || [];
  const phrase = [];
  let i = 0;
  const nounAt = tokens.slice(0, 3).findIndex((t) => COUNT_NOUN_RX.test(t));
  if (nounAt === -1) return tokens.slice(0, 4);
  for (; i <= nounAt; i += 1) phrase.push(tokens[i]);
  while (i < tokens.length) {
    const t = tokens[i];
    if (COUNT_SHOWN_RX.test(t) || COUNT_AGENCY_RX.test(t) || COUNT_DIRECT_RX.test(t)) { phrase.push(t); i += 1; continue; }
    if (COUNT_PREP_RX.test(t)) {
      phrase.push(t);
      i += 1;
      for (let k = 0; k < 3 && i < tokens.length && !COUNT_NOUN_RX.test(tokens[i]); k += 1, i += 1) phrase.push(tokens[i]);
      continue;
    }
    break;
  }
  return phrase;
}

/** Le ultime parole prima della cifra, nella stessa frase e senza attraversare un'altra cifra. */
function countWordsBefore(before) {
  const segment = foldText(String(before).split(/[.;!?\n,\d]/u).pop());
  return (segment.match(/[\p{L}]+/gu) || []).slice(-4);
}

const measureOfWords = (words) => {
  if (words.some((t) => COUNT_SHOWN_RX.test(t))) return 'shown';
  if (words.some((t) => COUNT_AGENCY_RX.test(t))) return 'agency';
  if (words.some((t) => COUNT_DIRECT_RX.test(t))) return 'direct';
  return null;
};

/** Il nome del dato (comune, professione, datore) legato alla cifra, o `null`. */
function countNameOf(after, before, facts) {
  const names = [...facts.typed.byName.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return null;
  const afterText = foldText(String(after).split(/[,;.()[\]!?\n\d]/u)[0]).split(' ').slice(0, 8).join(' ');
  const beforeText = foldText(String(before).split(/[.;!?\n,\d]/u).pop());
  for (const name of names) {
    const body = `(?<![\\p{L}\\p{N}])${escapeRx(name)}(?![\\p{L}\\p{N}])`;
    const inAfter = new RegExp(body, 'u').exec(afterText);
    if (inAfter && !CANTON_WORD_BEFORE_RX.test(afterText.slice(0, inAfter.index))) return name;
    const inBefore = new RegExp(`${body}(?:\\s*[:(–—-]|\\s+(?:con|ha|hanno|conta|mit|avec|with|has|hat|ont|a|in|di))?\\s*$`, 'u').exec(beforeText);
    if (inBefore && !CANTON_WORD_BEFORE_RX.test(beforeText.slice(0, inBefore.index))) return name;
  }
  return null;
}

/**
 * Una cifra-conteggio e' un fatto del dato nella MISURA che l'articolo nomina. Con una misura riconosciuta (nome del
 * dato, elenco, agenzia, nuovi/diretti) il valore deve stare in QUELLA misura. Senza una misura riconoscibile la regola
 * piu' sicura: ammessa solo se NON ambigua, cioe' se il valore compare in UNA sola misura del dato; se compare in
 * piu' misure (o in nessuna) e' rifiutata, e per passare l'articolo deve dire di cosa parla. I due totali di annunci
 * (`direct` e `shown`) che hanno lo stesso valore contano come una sola misura.
 *
 * @returns {{ ok: boolean, measure: string | null }}
 */
export function countMeasureVerdict(value, after, before, facts) {
  const name = countNameOf(after, before, facts);
  if (name) return { ok: facts.typed.byName.get(name).values.has(value), measure: `name:${name}` };
  const measure = measureOfWords(countPhraseAfter(after)) || measureOfWords(countWordsBefore(before));
  if (measure) return { ok: facts.typed[measure].has(value), measure };
  // `direct` e `shown` sono i due totali di annunci e coincidono spesso (12 nuovi e 12 in elenco): se il valore e' solo
  // in questi due, vale per entrambe le letture e conta come UNA misura.
  const totals = ['direct', 'shown'].some((key) => facts.typed[key].has(value)) ? 1 : 0;
  let holders = totals + (facts.typed.agency.has(value) ? 1 : 0);
  for (const entry of facts.typed.byName.values()) if (entry.values.has(value)) holders += 1;
  return { ok: holders === 1, measure: null };
}


/** I link Markdown di un testo: `[etichetta](bersaglio)`. */
function linkTargets(text) {
  return [...String(text).matchAll(/\[[^\]]*\]\(([^)\s]*)\)/g)].map((m) => m[1]);
}

/** I link Markdown con la loro etichetta: `{ label, target }`. */
function linkPairs(text) {
  return [...String(text).matchAll(/\[([^\]]*)\]\(([^)\s]*)\)/g)].map((m) => ({ label: m[1], target: m[2] }));
}

/** Titolo confrontabile: senza enfasi Markdown, maiuscole, accenti, punteggiatura e spazi multipli. */
const titleKey = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[*_`~]+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const isSiteTarget = (target) => /^\/(?!\/)/.test(target) || /^https?:\/\/(?:www\.)?frontaliereticino\.ch(?:[/?#]|$)/i.test(target);
const sitePath = (target) => target.replace(/^https?:\/\/(?:www\.)?frontaliereticino\.ch/i, '').replace(/[?#].*$/, '');

/**
 * Verifica l'articolo generato contro il SOURCE CONTENT del formato. Se la fonte
 * non e' del formato (`JOBS_FORMAT_MARKER` assente) non si applica: `applies: false`.
 * Parte dal testo della fonte, non da un oggetto a parte, cosi' vale anche alla
 * ripresa di una traduzione, che ricarica solo il testo.
 *
 * Violazioni (`code`):
 *   - `number-not-in-source`: una cifra dell'articolo (in una qualsiasi lingua)
 *     non e' un FATTO NUMERICO del SOURCE CONTENT (`jobsFormatFacts`: conteggi, ore, giorni del suo tipo), ne' una
 *     data, un orario o un nome del dato scritti per intero;
 *   - `date-not-in-source`: un'espressione con forma di data (`scanDates`: «12 dicembre», «dal 12 dic.»,
 *     «December 12», «12. Dezember», `12.03.2026`...) che il dato non indica. Le date sono riconosciute PRIMA dei
 *     numeri e le loro cifre non diventano mai conteggi;
 *   - `currency-amount`: un importo in valuta (mai stipendi);
 *   - `foreign-link` (in ogni lingua, contro i percorsi ammessi della lingua): un link a pagine del sito o a siti esterni che
 *     il SOURCE CONTENT non ha indicato;
 *   - `missing-job-links` (in ogni lingua presente): meno annunci dell'elenco linkati del minimo; un annuncio e' linkato
 *     solo da un link `[titolo](percorso)` con il suo titolo nell'etichetta e il suo percorso come bersaglio.
 *
 * @param {{ content?: Record<string, Record<string, unknown>> }} data
 * @param {string} pageContent
 * @param {{ final?: boolean, destinations?: object, section?: string }} [options] `final`: controllo sull'articolo FINALE, dopo
 *   riparazioni e arricchimento. Oltre ai percorsi della fonte accetta SOLO i link che il linker
 *   deterministico (`createBodyLinkMatcher` della `section`, lo stesso di `enrichArticleInternalLinks`) emette per
 *   QUESTO articolo: la destinazione di `body-link-destinations.json` che ha un'ancora nel testo della lingua. Una
 *   destinazione valida ma senza ancora (la aggiungerebbe una riparazione, non il linker) resta `foreign-link`,
 *   come ogni altro bersaglio.
 * @returns {{ applies: boolean, ok: boolean, violations: Array<{ code: string, detail: string }> }}
 */
export function verifyJobsFormatArticle(data, pageContent, { final = false, destinations = loadBodyLinkDestinations(), section = 'frontaliere' } = {}) {
  const source = typeof pageContent === 'string' ? pageContent : '';
  if (!source.startsWith(JOBS_FORMAT_MARKER)) return { applies: false, ok: true, violations: [] };

  const jobPaths = [...source.matchAll(/\| Link: (\/\S+)\s*$/gm)].map((m) => m[1]);
  const pagePaths = [...source.matchAll(/^- Pagina: (\/\S+)/gm)].map((m) => m[1]);
  // Percorsi ammessi PER LINGUA. Gli annunci hanno lo stesso percorso in ogni lingua (lo shard e' italiano):
  // si usa quello italiano. Le pagine indicate dalla fonte dipendono dalla lingua: per en/de/fr si usa il
  // percorso della stessa destinazione in quella lingua (da `body-link-destinations.json`), oltre a quello
  // italiano. Nel controllo finale si aggiungono SOLO le destinazioni che il linker deterministico emette per
  // questo articolo (un'ancora del testo che il suo matcher porta a quella destinazione), non l'intero elenco.
  const itPaths = destinationPaths('it', destinations);
  const linkTexts = articleTexts(data?.content);
  const linkerMatcher = final ? createBodyLinkMatcher({ sectionName: section, destinations }) : null;
  const linkerIdsFor = (locale) => {
    const ids = new Set();
    for (const { locale: l, text } of linkTexts) {
      if (l === locale) for (const match of linkerMatcher(text, locale)) ids.add(match.id);
    }
    return ids;
  };
  const allowedByLocale = new Map();
  const allowedFor = (locale) => {
    if (allowedByLocale.has(locale)) return allowedByLocale.get(locale);
    const allowed = new Set([...jobPaths, ...pagePaths]);
    const localized = destinationPaths(locale, destinations);
    const emitted = final ? linkerIdsFor(locale) : new Set();
    for (const [id, itPath] of Object.entries(itPaths)) {
      const target = localized[id];
      if (typeof target !== 'string') continue;
      if (pagePaths.includes(itPath) || emitted.has(id)) allowed.add(target);
      if (emitted.has(id) && typeof itPath === 'string') allowed.add(itPath);
    }
    allowedByLocale.set(locale, allowed);
    return allowed;
  };
  // I FATTI NUMERICI della fonte, ognuno col suo tipo (conteggi, ore, giorni, date, nomi con cifre): mai le cifre
  // di indici, date o nomi del testo della fonte come numeri liberi.
  const facts = jobsFormatFacts(source);
  const violations = [];

  for (const { locale, field, text } of publishedTexts(data)) {
    const stray = numbersNotInFacts(text, locale, facts);
    if (stray.length) violations.push({ code: 'number-not-in-source', detail: `${locale}.${field}: ${stray.slice(0, 6).join(', ')}` });
    const strayDates = datesNotInFacts(text, locale, facts);
    if (strayDates.length) violations.push({ code: 'date-not-in-source', detail: `${locale}.${field}: ${strayDates.slice(0, 4).join(', ')}` });
    const money = moneyAmount(text);
    if (money !== null) violations.push({ code: 'currency-amount', detail: `${locale}.${field}: ${money.slice(0, 24)}` });
  }

  // Link: per OGNI lingua presente, contro i percorsi ammessi di quella lingua; e il minimo di annunci linkati
  // si conta per lingua (una traduzione senza link agli annunci e' rifiutata come l'italiano).
  // L'annuncio conta come linkato solo se QUALCHE link ha come bersaglio il suo percorso E come etichetta il suo
  // titolo (il formato produce `[titolo](/percorso/)`): URL sparsi in un footer o in un altro campo, senza il titolo
  // nell'etichetta, non legano nulla. Gli annunci gemelli (stesso titolo) si distinguono per percorso.
  const titleByPath = new Map();
  for (const m of source.matchAll(/^\d+\. (.+) \| Datore: .+ \| Comune: .+ \| Comparso il: \d{4}-\d{2}-\d{2} \| Link: (\/\S+)\s*$/gm)) {
    titleByPath.set(m[2], titleKey(m[1]));
  }
  const usedByLocale = new Map();
  for (const { locale, field, text } of linkTexts) {
    const allowed = allowedFor(locale);
    if (!usedByLocale.has(locale)) usedByLocale.set(locale, new Set());
    for (const { label, target } of linkPairs(text)) {
      if (/^nav:[a-z0-9-]+$/.test(target)) continue;
      const path = isSiteTarget(target) ? sitePath(target) : null;
      if (path !== null && allowed.has(path)) {
        const title = titleByPath.get(path);
        // Senza titolo noto (riga d'elenco non standard) vale il solo percorso; con titolo, l'etichetta deve corrispondere.
        if (title === undefined || (title && titleKey(label) === title)) usedByLocale.get(locale).add(path);
        continue;
      }
      violations.push({ code: 'foreign-link', detail: `${locale}.${field}: ${target.slice(0, 80)}` });
    }
  }
  // L'elenco ha 8-15 offerte e il prompt chiede TUTTI gli annunci: il minimo e' il numero di annunci in elenco.
  const minLinked = jobPaths.length;
  for (const [locale, used] of usedByLocale) {
    const linkedJobs = jobPaths.filter((p) => used.has(p)).length;
    if (linkedJobs < minLinked) {
      violations.push({ code: 'missing-job-links', detail: `${locale}: ${linkedJobs} link agli annunci su ${jobPaths.length} (minimo ${minLinked})` });
    }
  }
  return { applies: true, ok: violations.length === 0, violations };
}

/** Riga leggibile delle violazioni, per `qualityRejectError` e i log. */
export function describeJobsFormatViolations(verdict) {
  return (verdict?.violations || []).slice(0, 4).map((v) => `${v.code} (${v.detail})`).join('; ');
}
