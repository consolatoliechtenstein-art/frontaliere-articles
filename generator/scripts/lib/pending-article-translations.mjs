import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeJsonAtomic } from './atomic-write-json.mjs';
import { writeFileAtomic } from './atomic-write-file.mjs';
import { isSourcePassthrough } from './article-free-mt.mjs';
import { hasUsableTranslatedText } from './body2-payload-verdict.mjs';
import { pendingBodyTranslations } from './free-mt-recovery.mjs';
import { tokenizeIt, jaccardSim, containmentSim } from './it-text-similarity.mjs';
import { filterDistinctive } from './dup-stoplist.mjs';

export const MAX_PENDING_TRANSLATION_ATTEMPTS = 3;
export const MAX_PENDING_TRANSLATION_DRAFTS_PER_SECTION = 50;
/**
 * Stato dei testi EN/DE/FR salvati nella bozza: sono candidati NON verificati.
 * Solo l'italiano ha superato i gate al momento del salvataggio; le traduzioni
 * (anche quelle gia' presenti) rigirano tutti i gate a ogni ripresa, prima di
 * ogni pubblicazione. La directory della bozza non e' una superficie
 * pubblicata (nessun build-api, sitemap o feed la legge).
 */
export const PENDING_TRANSLATION_STATE = 'unverified-candidate';

function draftFilePath(directory, articleId) {
  const key = createHash('sha256').update(articleId).digest('hex');
  return path.join(directory, `${key}.json`);
}

export function normalizePendingTranslationDraft(raw, expectedSection) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== 1) {
    throw new Error('pending translation draft has an unsupported schema');
  }
  const articleId = typeof raw.articleId === 'string' ? raw.articleId.trim() : '';
  const sourceUrl = typeof raw.sourceUrl === 'string' ? raw.sourceUrl.trim() : '';
  if (!articleId || !sourceUrl || raw.section !== expectedSection) {
    throw new Error('pending translation draft has an invalid article id, source URL, or section');
  }
  if (!Number.isInteger(raw.attempts) || raw.attempts < 1 || raw.attempts > MAX_PENDING_TRANSLATION_ATTEMPTS) {
    throw new Error(`pending translation draft has invalid attempt count for ${articleId}`);
  }
  if (typeof raw.pageContent !== 'string' || !raw.data?.content?.it || typeof raw.data.content.it !== 'object') {
    throw new Error(`pending translation draft is missing its verified Italian source for ${articleId}`);
  }
  if (raw.data.id !== articleId) {
    throw new Error(`pending translation draft article identity does not match its data for ${articleId}`);
  }
  if (!Array.isArray(raw.missingFields)) {
    throw new Error(`pending translation draft has invalid missing fields for ${articleId}`);
  }
  if (!raw.sourceContext || typeof raw.sourceContext !== 'object' || Array.isArray(raw.sourceContext)) {
    throw new Error(`pending translation draft has invalid source context for ${articleId}`);
  }
  for (const key of ['createdAt', 'updatedAt', 'verifiedAt']) {
    if (typeof raw[key] !== 'string' || Number.isNaN(Date.parse(raw[key]))) {
      throw new Error(`pending translation draft has invalid ${key} for ${articleId}`);
    }
  }
  const draft = {
    schema: 1,
    section: expectedSection,
    articleId,
    sourceUrl,
    sourceContext: raw.sourceContext,
    pageContent: raw.pageContent,
    sourceDate: typeof raw.sourceDate === 'string' ? raw.sourceDate : '',
    sourceTitle: typeof raw.sourceTitle === 'string' ? raw.sourceTitle : '',
    data: raw.data,
    attempts: raw.attempts,
    missingFields: [...new Set(raw.missingFields.map((field) => String(field)).filter(Boolean))],
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    verifiedAt: raw.verifiedAt,
  };
  const descriptors = pendingTranslationFieldDescriptors(draft.data);
  if (draft.missingFields.some((field) => !descriptors.some((item) => item.key === field))) {
    throw new Error(`pending translation draft has an unknown missing field for ${articleId}`);
  }
  if (raw.translationsVerified === true
    || (raw.translationState !== undefined && raw.translationState !== PENDING_TRANSLATION_STATE)) {
    throw new Error(`pending translation draft cannot mark translations as verified for ${articleId}`);
  }
  // Derivati, mai fidati dal file: ogni campo tradotto presente e' un candidato
  // non verificato finche' l'articolo non supera i gate e viene pubblicato.
  draft.translationState = PENDING_TRANSLATION_STATE;
  draft.translationsVerified = false;
  draft.unverifiedFields = descriptors
    .map(({ key }) => key)
    .filter((key) => !draft.missingFields.includes(key));
  return draft;
}

/** Required translated fields derived from the verified Italian source. */
export function pendingTranslationFieldDescriptors(data) {
  const italian = data?.content?.it;
  if (!italian || typeof italian !== 'object' || Array.isArray(italian)) return [];
  const fields = [];
  for (const locale of ['en', 'de', 'fr']) {
    for (const field of ['title', 'excerpt']) {
      if (typeof italian[field] === 'string' && italian[field].trim()) {
        fields.push({ key: `${locale}.${field}`, locale, field, source: italian[field] });
      }
    }
    for (const field of Object.keys(italian)
      .filter((key) => /^body\d+$/.test(key) && typeof italian[key] === 'string' && italian[key].trim())
      .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))) {
      fields.push({ key: `${locale}.${field}`, locale, field, source: italian[field] });
    }
    if (Array.isArray(italian.faq)) {
      for (const [index, pair] of italian.faq.entries()) {
        for (const part of ['q', 'a']) {
          if (typeof pair?.[part] === 'string' && pair[part].trim()) {
            fields.push({
              key: `${locale}.faq[${index}].${part}`,
              locale,
              field: 'faq',
              faqIndex: index,
              faqPart: part,
              source: pair[part],
            });
          }
        }
      }
    }
  }
  return fields;
}

/**
 * Only fields without a usable locale translation are retried.
 *
 * `excludeLocales`: lingue gia' escluse dalla pubblicazione (pubblicazione
 * parziale, decisione 17): i loro campi mancano per scelta e non si contano
 * piu' come difetto dell'articolo.
 */
export function missingPendingTranslationFields(data, { excludeLocales = [] } = {}) {
  const bodyPending = new Set(
    pendingBodyTranslations(data).map(({ locale, field }) => `${locale}.${field}`),
  );
  return pendingTranslationFieldDescriptors(data)
    .filter(({ locale }) => !excludeLocales.includes(locale))
    .filter(({ key, locale, field, source, faqIndex, faqPart }) => {
      const content = data?.content?.[locale];
      const value = faqPart ? content?.faq?.[faqIndex]?.[faqPart] : content?.[field];
      return bodyPending.has(key)
        || !hasUsableTranslatedText(value, locale)
        || isSourcePassthrough(value, source);
    })
    .map(({ key }) => key);
}

/** Clear exactly the fields recorded as missing before a resume-only retry. */
export function clearPendingTranslationFields(data, missingFields) {
  if (!Array.isArray(missingFields)) throw new TypeError('missingFields must be an array');
  const descriptors = new Map(pendingTranslationFieldDescriptors(data).map((field) => [field.key, field]));
  for (const key of [...new Set(missingFields)]) {
    const descriptor = descriptors.get(key);
    if (!descriptor) throw new Error(`pending translation draft references unknown field '${key}'`);
    const content = data.content[descriptor.locale] ||= {};
    if (!descriptor.faqPart) {
      delete content[descriptor.field];
      continue;
    }
    if (!Array.isArray(content.faq)) content.faq = [];
    while (content.faq.length <= descriptor.faqIndex) content.faq.push({});
    if (!content.faq[descriptor.faqIndex] || typeof content.faq[descriptor.faqIndex] !== 'object') {
      content.faq[descriptor.faqIndex] = {};
    }
    delete content.faq[descriptor.faqIndex][descriptor.faqPart];
  }
  return data;
}

/** Claim exactly one resume run; a third claim exhausts the durable budget. */
export function claimPendingTranslationDraft(draft, { now = new Date().toISOString() } = {}) {
  if (!draft || typeof draft !== 'object' || !Number.isInteger(draft.attempts)) {
    throw new TypeError('claimPendingTranslationDraft requires a validated draft');
  }
  if (draft.attempts >= MAX_PENDING_TRANSLATION_ATTEMPTS) return null;
  return { ...draft, attempts: draft.attempts + 1, updatedAt: now };
}

/** Read every durable draft for one section. Corrupt state is a hard error. */
export function listPendingTranslationDrafts(directory, section) {
  if (!fs.existsSync(directory)) return [];
  const names = fs.readdirSync(directory).filter((name) => /^[a-f0-9]{64}\.json$/u.test(name));
  const drafts = names.map((name) => {
    const file = path.join(directory, name);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`cannot read pending translation draft ${name}: ${error.message}`);
    }
    const draft = normalizePendingTranslationDraft(raw, section);
    if (draftFilePath(directory, draft.articleId) !== file) {
      throw new Error(`pending translation draft ${name} does not match its article identity`);
    }
    return draft;
  });
  return drafts.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.articleId.localeCompare(b.articleId));
}

/** Atomically write one draft. The caller removes it after success/exhaustion. */
export function writePendingTranslationDraft(directory, section, rawDraft) {
  const draft = normalizePendingTranslationDraft(rawDraft, section);
  const target = draftFilePath(directory, draft.articleId);
  const current = listPendingTranslationDrafts(directory, section);
  const alreadyExists = current.some((entry) => entry.articleId === draft.articleId);
  if (!alreadyExists && current.length >= MAX_PENDING_TRANSLATION_DRAFTS_PER_SECTION) {
    throw new Error(`pending translation draft capacity reached for ${section}`);
  }
  writeJsonAtomic(target, draft);
  return { saved: true, exhausted: draft.attempts >= MAX_PENDING_TRANSLATION_ATTEMPTS, draft };
}

export function removePendingTranslationDraft(directory, articleId) {
  if (typeof articleId !== 'string' || !articleId.trim()) throw new Error('articleId is required');
  try {
    fs.unlinkSync(draftFilePath(directory, articleId.trim()));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// ── Ripresa e scansione nello stesso slot ──────────────────────────────────
//
// Una bozza IT verificata in attesa di traduzione ha la priorita' sulla
// scansione, ma la ripresa non puo' consumare da sola lo slot: la misura del
// 2026-12-04/05 su 72 slot cantonali ne ha trovati 25 spesi in una
// `TRANSLATION_RESUME` che non si e' completata, 14 dei quali con la bozza
// rimasta incompleta. Ogni cantone ha 4 slot al giorno, quindi uno slot perso
// e' un quarto della giornata. La ripresa ha percio' un tetto di tempo proprio
// (qui sotto) e, finita senza pubblicare, il run prosegue con la scansione.
// Restano invariati il tetto di tentativi, la claim su disco prima di ogni
// chiamata e tutti i gate: questo modulo decide solo QUANTO tempo e QUANDO
// proseguire, non cosa e' pubblicabile.

/** Tetto predefinito della ripresa: 10 minuti di orologio. */
export const PENDING_TRANSLATION_RESUME_DEFAULT_MS = 10 * 60_000;
/**
 * Quota massima del budget duro del run che la ripresa puo' occupare, anche con
 * un override: l'altra meta' resta alla scansione (a 2340 s di budget duro del
 * workflow sono 1170 s alla ripresa e almeno altrettanti alla scansione).
 */
export const PENDING_TRANSLATION_RESUME_MAX_SHARE = 0.5;
/** Somiglianza minima fra titoli per dire che un candidato e' la stessa notizia di una bozza. */
export const PENDING_DRAFT_HEADLINE_SIMILARITY = 0.72;

/** Override `PENDING_TRANSLATION_RESUME_MAX_MS`: intero positivo, altrimenti `null` (si usa il predefinito). */
export function parsePendingTranslationResumeMs(raw) {
  const text = String(raw ?? '').trim();
  if (!/^[0-9]+$/u.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Tempo concesso alla ripresa e sua scadenza assoluta. Mai oltre la quota del
 * budget duro (`PENDING_TRANSLATION_RESUME_MAX_SHARE`) e mai oltre cio' che
 * resta del run: la deadline cooperativa del run non si sposta.
 */
export function resolvePendingTranslationResumeBudget({
  nowMs,
  runStartMs,
  hardWallMs,
  requestedMs = null,
}) {
  if (![nowMs, runStartMs, hardWallMs].every(Number.isFinite) || hardWallMs <= 0) {
    throw new TypeError('resolvePendingTranslationResumeBudget requires finite nowMs, runStartMs and a positive hardWallMs');
  }
  const requested = Number.isSafeInteger(requestedMs) && requestedMs > 0
    ? requestedMs
    : PENDING_TRANSLATION_RESUME_DEFAULT_MS;
  const shareCapMs = Math.floor(hardWallMs * PENDING_TRANSLATION_RESUME_MAX_SHARE);
  const remainingMs = Math.max(0, runStartMs + hardWallMs - nowMs);
  const budgetMs = Math.min(requested, shareCapMs, remainingMs);
  return {
    budgetMs,
    deadlineMs: nowMs + budgetMs,
    requestedMs: requested,
    shareCapMs,
    remainingMs,
  };
}

/**
 * Cosa fare quando la ripresa e' finita senza pubblicare: proseguire con la
 * scansione solo se resta tempo per aprire un nuovo tentativo. `minWindowMs` e'
 * il pavimento del generatore (`MIN_VIABLE_ATTEMPT_MS`); `softBlocked` e' la
 * scadenza morbida del run o un SIGTERM cooperativo.
 */
export function shouldScanAfterResume({ nowMs, runStartMs, hardWallMs, minWindowMs, softBlocked = false }) {
  if (softBlocked) return { scan: false, reason: 'soft-deadline-or-stop' };
  const remainingMs = runStartMs + hardWallMs - nowMs;
  if (!(remainingMs >= minWindowMs)) return { scan: false, reason: 'time-exhausted', remainingMs };
  return { scan: true, reason: 'time-available', remainingMs };
}

/** Minimo di token distintivi del titolo piu' corto perche' la containment valga come prova. */
export const HEADLINE_MIN_CONTAINMENT_TOKENS = 3;

/** Nome compatto confrontabile: minuscolo, senza accenti ne' punteggiatura. */
export function compactSourceKey(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, '');
}

function hostnameOf(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return new URL(text).hostname.replace(/^www\d?\./u, '').toLowerCase();
  } catch {
    return '';
  }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/iu.test(text) ? text.replace(/^www\d?\./iu, '').toLowerCase() : '';
}

/**
 * Chiavi compatte dei nomi di testata noti: ogni valore e' un nome («Corriere
 * del Ticino»), un host («www.corrieredelticino.ch») o un URL. Per un host
 * valgono l'etichetta di secondo livello («corrieredelticino») e l'host intero.
 * Gli host dei raccoglitori (news.google.com) non sono una testata.
 */
export function knownSourceKeys(values) {
  const keys = new Set();
  for (const value of Array.isArray(values) ? values : [values]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const host = hostnameOf(value);
    if (host) {
      if (host === 'news.google.com' || host.endsWith('.google.com')) continue;
      const labels = host.split('.');
      const label = compactSourceKey(labels.length >= 2 ? labels[labels.length - 2] : labels[0]);
      if (label.length >= 3) keys.add(label);
      const whole = compactSourceKey(host);
      if (whole.length >= 3) keys.add(whole);
    } else {
      const key = compactSourceKey(value);
      if (key.length >= 3) keys.add(key);
    }
  }
  return keys;
}

/**
 * I valori che identificano la testata di un candidato o di un titolo del
 * feed: campo source/publisher e host dichiarati dal feed o dal pool discovery,
 * piu' l'host dell'URL. Niente euristiche sul testo del titolo.
 */
export function knownSourceValuesFor(entry) {
  if (!entry || typeof entry !== 'object') return [];
  const meta = entry.meta && typeof entry.meta === 'object' ? entry.meta : {};
  const discoveryMeta = entry._discoveryCandidate?.meta && typeof entry._discoveryCandidate.meta === 'object'
    ? entry._discoveryCandidate.meta
    : {};
  return [
    entry.source,
    entry.sourceName,
    entry.publisher,
    entry._publisherHost,
    meta.sourceName,
    meta.publisherHost,
    meta.evidencePublisher,
    discoveryMeta.sourceName,
    discoveryMeta.publisherHost,
    entry.url,
  ].filter((value) => typeof value === 'string' && value.trim());
}

const TRAILING_SEGMENT = /^(.*\S)\s+[-–—|]\s+([^-–—|]{2,80})$/su;

// Elenco CHIUSO degli alias di una testata: il suo nome completo (la chiave
// compatta di `knownSourceKeys`: «rsi» e «rsich» per `rsi.ch`) e il nome seguito
// da UNA delle parole che le testate aggiungono davvero a se stesse («RSI News»,
// «RSI Notizie», «RSI Online»). Niente prefissi aperti: «RSI A2», «RSI Sport
// Ticino» o «RSI Lugano» non sono alias di «RSI» ma altre rubriche o notizie, e
// toglierli farebbe superare la soglia di somiglianza a una notizia diversa.
const SOURCE_ALIAS_SUFFIXES = Object.freeze(['news', 'notizie', 'online']);

/** Alias consentiti per le chiavi di testata note (nome completo e alias espliciti). */
export function sourceAliasKeys(keys) {
  const aliases = new Set();
  for (const key of keys) {
    aliases.add(key);
    for (const suffix of SOURCE_ALIAS_SUFFIXES) aliases.add(`${key}${suffix}`);
  }
  return aliases;
}

/**
 * Toglie il suffisso della testata («Titolo - Fonte», «Titolo – Fonte»,
 * «Titolo — Fonte», «Titolo | Fonte») SOLO se l'ultimo segmento e' il nome
 * COMPLETO di una testata nota o un suo alias esplicito (`sourceAliasKeys`),
 * presi da `knownSources` (nomi, host o URL: vedi `knownSourceKeys`). Un segmento
 * che non corrisponde a niente e' un sottotitolo («Ospedale – nuovo reparto di
 * cardiologia») o un'altra notizia («Titolo — RSI A2») e il titolo resta intero:
 * due titoli diversi non devono ridursi allo stesso prefisso.
 */
export function stripNewsSourceSuffix(title, knownSources = []) {
  const text = String(title || '').replace(/\s+/gu, ' ').trim();
  const match = TRAILING_SEGMENT.exec(text);
  if (!match) return text;
  const keys = knownSources instanceof Set ? knownSources : knownSourceKeys(knownSources);
  if (keys.size === 0) return text;
  const segment = compactSourceKey(match[2]);
  if (segment.length < 3) return text;
  return sourceAliasKeys(keys).has(segment) ? match[1].trim() : text;
}

function distinctiveHeadlineTokens(text, sourceKeys) {
  return filterDistinctive(tokenizeIt(stripNewsSourceSuffix(text, sourceKeys)));
}

/**
 * Somiglianza fra due titoli: l'UNICA implementazione, condivisa da
 * `create-article.mjs` (`headlineSimilarity`, che decide anche se un
 * candidato Google News e' la stessa notizia di una fonte diretta) e dal
 * controllo sulle bozze in attesa. Jaccard e containment (un titolo
 * interamente contenuto nell'altro) valgono solo se il piu' corto ha almeno
 * `minContainmentTokens` token distintivi, altrimenti la somiglianza e' 0:
 * «Lugano» e' contenuto al 100% in «Lugano, ospedale: nuovo reparto», e due
 * titoli generici con lo stesso unico token («Lugano» e «Lugano, meteo») hanno
 * Jaccard 1, senza che le notizie siano la stessa; sostituire l'URL di una con
 * quello dell'altra genera l'articolo dalla pagina sbagliata.
 * `minContainmentTokens: 0` ripristina Jaccard e containment incondizionati
 * (segnali Trends, brevi per natura). `sources` sono i nomi,
 * host o URL delle testate note dei due titoli: solo il loro suffisso si toglie.
 */
export function headlineSimilarity(a, b, {
  minContainmentTokens = HEADLINE_MIN_CONTAINMENT_TOKENS,
  sources = [],
} = {}) {
  const sourceKeys = knownSourceKeys(sources);
  const aTokens = distinctiveHeadlineTokens(a, sourceKeys);
  const bTokens = distinctiveHeadlineTokens(b, sourceKeys);
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const shorter = Math.min(new Set(aTokens).size, new Set(bTokens).size);
  // Il limite vale anche per il Jaccard: due titoli generici che condividono
  // l'unico token distintivo («Lugano» e «Lugano, meteo») hanno Jaccard 1 senza
  // essere la stessa notizia. Sotto il minimo non c'e' prova sufficiente.
  if (shorter < minContainmentTokens) return 0;
  const jaccard = jaccardSim(aTokens, bTokens);
  return Math.max(jaccard, containmentSim(aTokens, bTokens), containmentSim(bTokens, aTokens));
}

/** Somiglianza fra il titolo di un candidato e quello di una bozza in attesa. */
export function pendingDraftHeadlineSimilarity(a, b, options) {
  return headlineSimilarity(a, b, options);
}

/**
 * La bozza in attesa e il candidato della scansione sono la stessa notizia?
 * Stessa fonte (chiave normalizzata) oppure titolo molto simile al titolo
 * della fonte, della bozza o dell'articolo IT verificato. Evita di spendere una
 * generazione su cio' che la ripresa pubblichera': non e' il gate dei
 * duplicati, che resta quello di sempre contro il pubblicato.
 *
 * @returns {{ articleId: string, reason: 'same-source'|'similar-headline', score: number } | null}
 */
export function findPendingDraftConflict(drafts, candidate, {
  similarity = pendingDraftHeadlineSimilarity,
  normalizeUrl = (value) => String(value || '').trim(),
  threshold = PENDING_DRAFT_HEADLINE_SIMILARITY,
} = {}) {
  if (!Array.isArray(drafts) || drafts.length === 0 || !candidate) return null;
  const candidateKey = candidate.sourceUrl ? normalizeUrl(candidate.sourceUrl) : '';
  const candidateHeadline = typeof candidate.headline === 'string' ? candidate.headline.trim() : '';
  for (const draft of drafts) {
    if (candidateKey && draft.sourceUrl && normalizeUrl(draft.sourceUrl) === candidateKey) {
      return { articleId: draft.articleId, reason: 'same-source', score: 1 };
    }
    if (!candidateHeadline || typeof similarity !== 'function') continue;
    const sources = [
      ...(Array.isArray(candidate.sources) ? candidate.sources : []),
      ...knownSourceValuesFor(draft.sourceContext),
      draft.sourceUrl,
    ];
    const titles = [
      draft.sourceContext?.headline,
      draft.sourceTitle,
      draft.data?.content?.it?.title,
    ].filter((value) => typeof value === 'string' && value.trim());
    let best = 0;
    for (const title of titles) best = Math.max(best, similarity(candidateHeadline, title, { sources }) || 0);
    if (best >= threshold) return { articleId: draft.articleId, reason: 'similar-headline', score: best };
  }
  return null;
}

// ── Come finisce una ripresa: proseguire o lasciar decidere al catch di run ──

/**
 * `error`, le sue `cause` e gli `errors` di un AggregateError, fino a 5 livelli
 * (profondita' 0-4, come il walker di ai-models.mjs) e senza cicli. Le catene
 * reali di questo flusso sono piu' corte: vedi i test.
 */
export function errorCauseChain(error) {
  const chain = [];
  const seen = new Set();
  const walk = (entry, depth) => {
    if (!entry || typeof entry !== 'object' || depth > 4 || seen.has(entry)) return;
    seen.add(entry);
    chain.push(entry);
    if (Array.isArray(entry.errors)) for (const sub of entry.errors) walk(sub, depth + 1);
    walk(entry.cause, depth + 1);
  };
  walk(error, 0);
  return chain;
}

/**
 * Un errore e' un esaurimento dei provider se il roster intero e' a terra
 * (`ALL_MODELS_EXHAUSTED`) o se e' una quota esaurita, ma NON se la cascata non
 * e' nemmeno partita perche' la scadenza era gia' passata
 * (`deadlineExpiredBeforeCascade`): quello e' il tetto di tempo.
 */
export function isProviderExhaustionError(error, isQuotaExhausted = () => false) {
  if (!error || typeof error !== 'object') return false;
  if (error.deadlineExpiredBeforeCascade === true) return false;
  return error.code === 'ALL_MODELS_EXHAUSTED' || isQuotaExhausted(error) === true;
}

/**
 * Raccoglie gli esaurimenti dei provider visti durante la traduzione. Il
 * recupero per campo assorbe gli errori (un campo resta in attesa, il run
 * continua) e `assertNoPendingBodyTranslations` conserva solo i marker dei
 * campi: senza questo segnale, una cascata esaurita e un rifiuto del contratto
 * del body sono indistinguibili alla fine della ripresa.
 */
export function createProviderExhaustionTracker({ isQuotaExhausted = () => false } = {}) {
  let count = 0;
  let sites = [];
  return {
    /** Registra `error` se e' un esaurimento; `true` in quel caso. Non lancia mai. */
    note(error, site = '') {
      if (!isProviderExhaustionError(error, isQuotaExhausted)) return false;
      count += 1;
      if (site && !sites.includes(site)) sites.push(site);
      return true;
    },
    reset() {
      count = 0;
      sites = [];
    },
    snapshot() {
      return { count, sites: [...sites] };
    },
  };
}

/**
 * Classifica la fine di una ripresa che non ha pubblicato.
 *
 * Si prosegue con la scansione SOLO per un esito che riguarda la bozza.
 * Se invece a monte c'e' un guasto dei provider (quota o roster esauriti nella
 * catena delle cause, tier Codex fermato da budget, quota o fallimenti) la
 * scansione rigenererebbe l'italiano, rifarebbe il fact-check e lascerebbe una
 * seconda bozza ferma: si rilancia e il catch di livello run differisce come
 * prima. Il solo stop Codex ammesso e' la scadenza di FASE, che la ripresa
 * stessa ha causato e che `withCodexTranslateScopedDeadline` riapre.
 *
 * `resume-time-limit` richiede `deadlineExpiredBeforeCascade`: nessun provider
 * e' stato nemmeno chiamato prima della scadenza. Una quota esaurita appena
 * dopo lo stop iniziale ha chiamato i provider, quindi non e' un tetto di tempo.
 *
 * @returns {{ resume: boolean, reason: string }}
 */
export function classifyPendingResumeEnd(error, {
  isQuotaExhausted = () => false,
  codexStopReason = '',
  phaseDeadlineStopReason = '',
  pastInitialStop = false,
  wallExceeded = false,
  isQualityReject = false,
  isDuplicate = false,
} = {}) {
  const chain = errorCauseChain(error);
  // Due fonti: la catena delle cause e il segnale raccolto DURANTE la traduzione
  // per campo, che assorbe gli errori dei provider (`providerExhaustion`).
  const providerDown = (Number(error?.providerExhaustion?.count) || 0) > 0
    || chain.some((entry) => isProviderExhaustionError(entry, isQuotaExhausted));
  const codexDown = Boolean(codexStopReason) && codexStopReason !== phaseDeadlineStopReason;
  if (error?.pendingTranslationIncomplete) {
    if (providerDown) return { resume: false, reason: 'provider-exhausted' };
    if (codexDown) return { resume: false, reason: 'codex-stopped' };
    return { resume: true, reason: 'translation-incomplete' };
  }
  if (error?.code === 'ALL_MODELS_EXHAUSTED'
    && error.deadlineExpiredBeforeCascade === true
    && pastInitialStop
    && !wallExceeded) {
    return codexDown
      ? { resume: false, reason: 'codex-stopped' }
      : { resume: true, reason: 'resume-time-limit' };
  }
  if (isQualityReject) return { resume: true, reason: 'quality-reject' };
  if (isDuplicate) return { resume: true, reason: 'duplicate' };
  return { resume: false, reason: 'not-a-draft-outcome' };
}

// ── Residui di una ripresa fallita ─────────────────────────────────────────
//
// Fra la generazione della copertina e il lock di registrazione la ripresa puo'
// fallire (rigetto di qualita', identita', slug) dopo aver materializzato
// l'immagine e aggiornato i registri delle immagini. Pubblicare poi un altro
// articolo nello stesso run lascerebbe quei residui nel working tree, e il
// commit del workflow (`git add -A`) li porterebbe con se'. Dopo il lock il
// fallimento non e' mai un esito che prosegue (vedi `isQualityRejectError`).

function readBytesOrNull(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function listFilesOrNull(directory) {
  try {
    return new Set(fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

/** Contenuto (nome -> byte) dei file di una directory, non ricorsivo; null se non esiste. */
function readDirectoryContentOrNull(directory) {
  const names = listFilesOrNull(directory);
  if (names === null) return null;
  const content = new Map();
  for (const name of names) {
    const bytes = readBytesOrNull(path.join(directory, name));
    if (bytes !== null) content.set(name, bytes);
  }
  return content;
}

/**
 * Fotografa i file e le directory (non ricorsivo) che la fase immagini puo'
 * toccare. `directories` conserva i soli NOMI (le immagini pesano: un file
 * nuovo si toglie, uno sovrascritto si registra con `recordResumeResidueOverwrite`).
 * `contentDirectories` conserva ESISTENZA e BYTE di ogni file, per i record
 * piccoli che la ripresa puo' sovrascrivere o cancellare (i crediti delle
 * copertine in `content/image-credits/blog`): il ripristino riscrive i byte
 * originali, ricrea i file cancellati e toglie quelli nati nel tentativo.
 */
export function captureResumeResidueSnapshot({ files = [], directories = [], contentDirectories = [] } = {}) {
  return {
    files: files.map((file) => ({ file, bytes: readBytesOrNull(file) })),
    directories: directories.map((directory) => ({ directory, names: listFilesOrNull(directory) })),
    contentDirectories: contentDirectories.map((directory) => ({ directory, content: readDirectoryContentOrNull(directory) })),
  };
}

/**
 * Registra i BYTE di un file che la ripresa sta per sovrascrivere e che non era
 * nella fotografia (la copertina: il suo path lo decide il motore immagini solo
 * dopo la generazione, e un path gia' presente verrebbe sostituito dal rename).
 * Chiamata PRIMA della scrittura. Se il file e' gia' nella fotografia non lo
 * rifotografa (terrebbe i byte nuovi); se non esiste non registra nulla, e'
 * il confronto per nome delle directory a toglierlo.
 */
export function recordResumeResidueOverwrite(snapshot, file) {
  if (!snapshot || !Array.isArray(snapshot.files) || !file) return false;
  if (snapshot.files.some((entry) => entry.file === file)) return false;
  const bytes = readBytesOrNull(file);
  if (bytes === null) return false;
  snapshot.files.push({ file, bytes });
  return true;
}

/**
 * Riporta file e directory allo stato fotografato: toglie i file nuovi, rimette
 * i byte dei file cambiati (o toglie quelli nati dopo). Non tocca nulla che
 * esistesse gia' e non sia cambiato.
 */
export function restoreResumeResidue(snapshot) {
  const removed = [];
  const restored = [];
  const restoreBytes = (file, bytes) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, bytes);
    restored.push(file);
  };
  for (const { file, bytes } of snapshot.files) {
    const current = readBytesOrNull(file);
    if (bytes === null) {
      if (current !== null) {
        fs.rmSync(file, { force: true });
        removed.push(file);
      }
    } else if (current === null || !current.equals(bytes)) {
      restoreBytes(file, bytes);
    }
  }
  for (const { directory, names } of snapshot.directories) {
    const now = listFilesOrNull(directory);
    if (now === null) continue;
    for (const name of now) {
      if (names !== null && names.has(name)) continue;
      const file = path.join(directory, name);
      fs.rmSync(file, { force: true });
      removed.push(file);
    }
  }
  for (const { directory, content } of snapshot.contentDirectories || []) {
    const now = listFilesOrNull(directory) || new Set();
    // Nati nel tentativo: via. (Se la directory non esisteva, ogni file presente e' nato dopo.)
    for (const name of now) {
      if (content !== null && content.has(name)) continue;
      const file = path.join(directory, name);
      fs.rmSync(file, { force: true });
      removed.push(file);
    }
    // Sovrascritti o cancellati: i byte originali tornano, anche se il file non c'e' piu'.
    if (content === null) continue;
    for (const [name, bytes] of content) {
      const file = path.join(directory, name);
      const current = now.has(name) ? readBytesOrNull(file) : null;
      if (current === null || !current.equals(bytes)) restoreBytes(file, bytes);
    }
  }
  return { removed, restored };
}
