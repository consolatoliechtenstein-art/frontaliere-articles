/**
 * Pubblicazione parziale delle traduzioni (decisione 17 del proprietario).
 *
 * Al terzo tentativo fallito di una bozza, l'articolo che ha l'italiano e
 * almeno le lingue gia' verificate si pubblica comunque: la lingua incompleta
 * non ha slug, body, meta, pagina ne' hreflang finche' una ripresa la completa
 * (o scade). Questo modulo e' PURO (nessuna rete, nessun LLM): contiene le
 * decisioni e il formato su disco; `create-article.mjs` lo cabla nella pipeline.
 *
 * ── Interruttore ───────────────────────────────────────────────────────────
 * `PARTIAL_TRANSLATION_PUBLISH` (Remote Config, mappato in `RC_TO_ENV`).
 * Default locale SPENTO: spento significa il comportamento di prima (la bozza
 * esaurita si scarta). Si accende solo con `1`/`true`/`on`/`yes`.
 *
 * ── Record di ripresa ──────────────────────────────────────────────────────
 * `data/sections/<sezione>/partial-publish-resume/<sha256(articleId)>.json`,
 * fuori da `dist/api` (nessun build-api, sitemap o feed lo legge). Porta la
 * bozza verificata (IT + lingue pubblicate) per riprendere SOLO le lingue
 * mancanti, e il calendario dei tentativi: 1 h, poi 6 h, poi 24 h, poi uno al
 * giorno; scade a 7 giorni dalla pubblicazione.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeJsonAtomic } from './atomic-write-json.mjs';
import { hasUsableTranslatedText } from './body2-payload-verdict.mjs';
import { isSourcePassthrough } from './article-free-mt.mjs';
import { pendingTranslationFieldDescriptors } from './pending-article-translations.mjs';

export const PARTIAL_TRANSLATION_PUBLISH_ENV = 'PARTIAL_TRANSLATION_PUBLISH';
export const PARTIAL_RESUME_DIRNAME = 'partial-publish-resume';
export const PARTIAL_RESUME_SCHEMA = 1;
export const TRANSLATION_LOCALES = Object.freeze(['en', 'de', 'fr']);
export const ARTICLE_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);

const HOUR_MS = 60 * 60_000;
/** Attesa PRIMA del tentativo n (1-based): 1 h, 6 h, 24 h, poi 24 h. */
export const PARTIAL_RESUME_BACKOFF_MS = Object.freeze([HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS]);
export const PARTIAL_RESUME_DAILY_MS = 24 * HOUR_MS;
export const PARTIAL_RESUME_TTL_MS = 7 * 24 * HOUR_MS;
/** Tetto duro ai tentativi: 1 h + 6 h + 24 h + uno al giorno nei 7 giorni. */
export const PARTIAL_RESUME_MAX_ATTEMPTS = 8;
/** Tolleranza sulla coerenza delle date di un record (orologi dei runner). */
export const PARTIAL_RESUME_CLOCK_TOLERANCE_MS = 60_000;

/** Vero solo con un valore esplicitamente acceso: l'assenza e' «spento». */
export function partialTranslationPublishEnabled(env = process.env) {
  const raw = env?.[PARTIAL_TRANSLATION_PUBLISH_ENV];
  return typeof raw === 'string' && /^(1|true|on|yes)$/iu.test(raw.trim());
}

/** Directory dei record di una sezione, accanto a quella delle bozze pending. */
export function partialResumeDirFor(pendingTranslationDir) {
  if (typeof pendingTranslationDir !== 'string' || !pendingTranslationDir) return null;
  return path.join(path.dirname(pendingTranslationDir), PARTIAL_RESUME_DIRNAME);
}

// ── Lingue mancanti ─────────────────────────────────────────────────────────

/** `['de.title','fr.faq[0].q']` -> `['de','fr']` (solo en/de/fr, in ordine fisso). */
export function missingLocalesOf(missingFields) {
  const found = new Set();
  for (const key of Array.isArray(missingFields) ? missingFields : []) {
    const locale = String(key).split('.')[0];
    if (TRANSLATION_LOCALES.includes(locale)) found.add(locale);
  }
  return TRANSLATION_LOCALES.filter((locale) => found.has(locale));
}

/** Le lingue pubblicate di un articolo: tutte meno quelle dichiarate parziali. */
export function articleLocales(data) {
  const partial = Array.isArray(data?._partialLocales) ? data._partialLocales : [];
  return ARTICLE_LOCALES.filter((locale) => !partial.includes(locale));
}

/**
 * Decide se si puo' pubblicare senza le lingue incomplete. L'italiano e'
 * obbligatorio e deve esserci; con tutte e tre le traduzioni mancanti si
 * pubblica l'IT da solo (decisione 17: «IT con le lingue verificate», anche
 * nessuna). Una lingua con un solo campo mancante e' incompleta per intero:
 * niente pagina a meta'.
 */
export function planPartialPublish(data, missingFields) {
  const missingLocales = missingLocalesOf(missingFields);
  const italian = data?.content?.it;
  if (!italian || typeof italian !== 'object' || Array.isArray(italian)) {
    return { ok: false, reason: 'italian-source-missing', missingLocales, publishedLocales: [] };
  }
  if (missingLocales.length === 0) {
    return { ok: false, reason: 'nothing-missing', missingLocales, publishedLocales: [...ARTICLE_LOCALES] };
  }
  const publishedLocales = ARTICLE_LOCALES.filter((locale) => !missingLocales.includes(locale));
  return { ok: true, reason: null, missingLocales, publishedLocales };
}

/**
 * Toglie le lingue incomplete dall'articolo e lo marca (`_partialLocales`,
 * non enumerabile: non entra nei JSON serializzati). Slug, contenuto e alt
 * della lingua spariscono: nulla di cio' che resta puo' indicarla.
 */
export function stripLocalesFromArticle(data, locales) {
  const strip = TRANSLATION_LOCALES.filter((locale) => (locales ?? []).includes(locale));
  // L'alt della lingua tolta non e' un campo che la ripresa traduce (arriva dalla
  // risposta primaria, non dalla traduzione): si mette da parte in `_partialImageAlt`
  // (non enumerabile) e il record di ripresa lo porta, cosi' la lingua puo' tornare
  // visibile con TUTTI i campi dell'articolo completo (`restoreImageAltForLocales`).
  const stashedAlt = {};
  for (const locale of strip) {
    if (data.content) delete data.content[locale];
    if (data.slugs) delete data.slugs[locale];
    if (data.imageAlt && typeof data.imageAlt === 'object') {
      if (typeof data.imageAlt[locale] === 'string') stashedAlt[locale] = data.imageAlt[locale];
      delete data.imageAlt[locale];
    }
  }
  const previousAlt = data._partialImageAlt && typeof data._partialImageAlt === 'object' ? data._partialImageAlt : {};
  Object.defineProperty(data, '_partialImageAlt', {
    value: { ...previousAlt, ...stashedAlt },
    configurable: true,
    writable: true,
    enumerable: false,
  });
  // I marker «body in attesa» delle lingue tolte non sono piu' un debito.
  const pendingBodies = data._pendingBodyTranslations;
  if (Array.isArray(pendingBodies)) {
    for (let index = pendingBodies.length - 1; index >= 0; index -= 1) {
      if (strip.includes(pendingBodies[index]?.locale)) pendingBodies.splice(index, 1);
    }
  }
  if (Array.isArray(data._slugI18nFallbacks)) {
    data._slugI18nFallbacks = data._slugI18nFallbacks.filter((record) => !strip.includes(record?.locale));
  }
  const previous = Array.isArray(data._partialLocales) ? data._partialLocales : [];
  const merged = TRANSLATION_LOCALES.filter((locale) => previous.includes(locale) || strip.includes(locale));
  Object.defineProperty(data, '_partialLocales', { value: merged, configurable: true, writable: true, enumerable: false });
  return data;
}

/** `{en,de,fr}` ristretto alle lingue pubblicate: i gate non vedono `undefined`. */
export function contentByPublishedLocale(data, locales = TRANSLATION_LOCALES) {
  const out = {};
  for (const locale of locales) {
    if (articleLocales(data).includes(locale) && data?.content?.[locale]) out[locale] = data.content[locale];
  }
  return out;
}

// ── Campi della lingua: «tolto» implica «ricreato o la lingua non esce» ─────

/** Gli alt tolti con le lingue (vedi `stripLocalesFromArticle`), per il record. */
export function strippedImageAltOf(data) {
  const stash = data?._partialImageAlt;
  if (!stash || typeof stash !== 'object') return {};
  const out = {};
  for (const locale of TRANSLATION_LOCALES) {
    if (typeof stash[locale] === 'string' && stash[locale].trim()) out[locale] = stash[locale];
  }
  return out;
}

const IMAGE_ALT_FALLBACK_PREFIX = Object.freeze({
  it: 'Immagine editoriale relativa a: ',
  en: 'Editorial image related to: ',
  de: 'Redaktionelles Bild zu: ',
  fr: 'Image éditoriale relative à: ',
});

/** Alt deterministico di una lingua, dal suo titolo: l'unica definizione del ripiego. */
export function fallbackImageAlt(locale, title) {
  const prefix = IMAGE_ALT_FALLBACK_PREFIX[locale];
  const text = typeof title === 'string' ? title.trim() : '';
  return prefix && text ? `${prefix}${text}` : '';
}

/**
 * Rimette `imageAlt[locale]` alle lingue che la ripresa sta per pubblicare.
 * Si usa l'alt della risposta primaria (nel record) se e' un testo usabile nella
 * lingua e non e' l'alt italiano ricopiato; altrimenti il ripiego deterministico
 * dal titolo gia' tradotto. Un articolo la cui fonte italiana non ha alt non ne
 * pretende uno. Restituisce le lingue per cui non e' stato possibile.
 */
export function restoreImageAltForLocales(data, locales, stash = {}) {
  const sourceAlt = typeof data?.imageAlt?.it === 'string' ? data.imageAlt.it.trim() : '';
  if (!sourceAlt) return [];
  const unresolved = [];
  for (const locale of locales) {
    if (!data.imageAlt || typeof data.imageAlt !== 'object') data.imageAlt = {};
    const current = data.imageAlt[locale];
    const candidates = [current, stash?.[locale]];
    let chosen = candidates.find((value) => typeof value === 'string' && value.trim()
      && hasUsableTranslatedText(value, locale) && !isSourcePassthrough(value, sourceAlt));
    if (!chosen) chosen = fallbackImageAlt(locale, data?.content?.[locale]?.title);
    if (chosen) data.imageAlt[locale] = chosen;
    else unresolved.push(locale);
  }
  return unresolved;
}

/**
 * I campi che una lingua deve avere PER ESSERE VISIBILE (slug + body + meta), uguali
 * a quelli dell'articolo completo: titolo, estratto e alt (meta), body e FAQ del
 * sorgente italiano. Validazione prima di rendere visibile la lingua; vuota = ok.
 */
export function missingPublicationFields(data, locales) {
  const italian = data?.content?.it ?? {};
  const missing = [];
  const present = (value) => typeof value === 'string' && value.trim() !== '';
  for (const locale of locales) {
    const content = data?.content?.[locale];
    for (const field of ['title', 'excerpt']) {
      if (present(italian[field]) && !present(content?.[field])) missing.push(`${locale}.${field}`);
    }
    for (const field of Object.keys(italian).filter((key) => /^body\d+$/u.test(key) && present(italian[key]))) {
      if (!present(content?.[field])) missing.push(`${locale}.${field}`);
    }
    if (Array.isArray(italian.faq) && italian.faq.length > 0
      && (!Array.isArray(content?.faq) || content.faq.length < italian.faq.length)) {
      missing.push(`${locale}.faq`);
    }
    if (present(data?.imageAlt?.it) && !present(data?.imageAlt?.[locale])) missing.push(`${locale}.imageAlt`);
    if (!present(data?.slugs?.[locale])) missing.push(`${locale}.slug`);
  }
  return missing;
}

// ── Calendario dei tentativi ────────────────────────────────────────────────

/** Attesa prima del tentativo n (1-based). */
export function partialResumeDelayMs(attemptNumber) {
  const index = Math.max(1, Math.trunc(attemptNumber)) - 1;
  return index < PARTIAL_RESUME_BACKOFF_MS.length ? PARTIAL_RESUME_BACKOFF_MS[index] : PARTIAL_RESUME_DAILY_MS;
}

function toMs(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(ms)) throw new TypeError(`invalid time: ${String(value)}`);
  return ms;
}

function recordFilePath(directory, articleId) {
  return path.join(directory, `${createHash('sha256').update(articleId).digest('hex')}.json`);
}

export function partialResumeFilePath(directory, articleId) {
  if (typeof articleId !== 'string' || !articleId.trim()) throw new Error('articleId is required');
  return recordFilePath(directory, articleId.trim());
}

/**
 * Costruisce il record alla pubblicazione parziale. `draft` e' la bozza
 * verificata (forma di `normalizePendingTranslationDraft`) con le lingue
 * pubblicate al loro posto e quelle mancanti ASSENTI.
 */
export function buildPartialResumeRecord({
  section, articleId, missingLocales, missingFields, attemptsSpent, draft, now = new Date(),
}) {
  const created = toMs(now);
  return {
    schema: PARTIAL_RESUME_SCHEMA,
    section,
    articleId,
    missingLocales: TRANSLATION_LOCALES.filter((locale) => missingLocales.includes(locale)),
    missingFields: [...new Set(missingFields)],
    attemptsSpent: Number.isInteger(attemptsSpent) ? attemptsSpent : 0,
    attempts: 0,
    createdAt: new Date(created).toISOString(),
    updatedAt: new Date(created).toISOString(),
    nextAttemptAt: new Date(created + partialResumeDelayMs(1)).toISOString(),
    expiresAt: new Date(created + PARTIAL_RESUME_TTL_MS).toISOString(),
    draft,
  };
}

export function normalizePartialResumeRecord(raw, expectedSection) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== PARTIAL_RESUME_SCHEMA) {
    throw new Error('partial publish resume record has an unsupported schema');
  }
  const articleId = typeof raw.articleId === 'string' ? raw.articleId.trim() : '';
  if (!articleId || raw.section !== expectedSection) {
    throw new Error('partial publish resume record has an invalid article id or section');
  }
  const missingLocales = Array.isArray(raw.missingLocales)
    ? TRANSLATION_LOCALES.filter((locale) => raw.missingLocales.includes(locale))
    : [];
  if (missingLocales.length === 0) throw new Error(`partial publish resume record has no missing locale for ${articleId}`);
  if (!Number.isInteger(raw.attempts) || raw.attempts < 0 || raw.attempts > PARTIAL_RESUME_MAX_ATTEMPTS) {
    throw new Error(`partial publish resume record has invalid attempts for ${articleId}`);
  }
  for (const key of ['createdAt', 'updatedAt', 'nextAttemptAt', 'expiresAt']) {
    if (typeof raw[key] !== 'string' || Number.isNaN(Date.parse(raw[key]))) {
      throw new Error(`partial publish resume record has invalid ${key} for ${articleId}`);
    }
  }
  if (!Array.isArray(raw.missingFields)) throw new Error(`partial publish resume record has invalid fields for ${articleId}`);
  if (!raw.draft || typeof raw.draft !== 'object' || raw.draft.articleId !== articleId
    || !raw.draft.data?.content?.it) {
    throw new Error(`partial publish resume record is missing its verified draft for ${articleId}`);
  }
  // Un campo che nessun descrittore dell'articolo conosce farebbe lanciare la
  // ripresa DOPO aver consumato il tentativo, a ogni run fino alla scadenza: il
  // record si respinge qui, alla lettura, e si scarta come gli altri invalidi.
  const knownFields = new Set(pendingTranslationFieldDescriptors(raw.draft.data).map((field) => field.key));
  const unknownField = raw.missingFields.map(String).find((field) => !knownFields.has(field));
  if (unknownField !== undefined) {
    throw new Error(`partial publish resume record references unknown field '${unknownField}' for ${articleId}`);
  }
  // Calendario coerente con backoff e TTL: scadenza entro createdAt + 7 giorni e
  // primo tentativo mai prima della pubblicazione. Tolleranza: un minuto.
  const createdMs = Date.parse(raw.createdAt);
  if (Date.parse(raw.expiresAt) > createdMs + PARTIAL_RESUME_TTL_MS + PARTIAL_RESUME_CLOCK_TOLERANCE_MS
    || Date.parse(raw.expiresAt) <= createdMs) {
    throw new Error(`partial publish resume record has an expiresAt outside the 7-day window for ${articleId}`);
  }
  if (Date.parse(raw.nextAttemptAt) < createdMs - PARTIAL_RESUME_CLOCK_TOLERANCE_MS) {
    throw new Error(`partial publish resume record has a nextAttemptAt before its creation for ${articleId}`);
  }
  return {
    schema: PARTIAL_RESUME_SCHEMA,
    section: expectedSection,
    articleId,
    missingLocales,
    missingFields: [...new Set(raw.missingFields.map(String))],
    attemptsSpent: Number.isInteger(raw.attemptsSpent) ? raw.attemptsSpent : 0,
    attempts: raw.attempts,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    nextAttemptAt: raw.nextAttemptAt,
    expiresAt: raw.expiresAt,
    draft: raw.draft,
  };
}

/** Scrive un record: idempotente. Uno gia' presente per lo stesso id non si tocca. */
export function writePartialResumeRecord(directory, section, rawRecord) {
  const record = normalizePartialResumeRecord(rawRecord, section);
  const target = recordFilePath(directory, record.articleId);
  if (fs.existsSync(target)) {
    // Un record valido per lo stesso id non si tocca (idempotente); uno illeggibile
    // non porta alcuna informazione e non deve fermare il publish gia' registrato:
    // lo si sostituisce con quello nuovo, con un avviso.
    try {
      return { written: false, record: readPartialResumeFile(target, section) };
    } catch (error) {
      warnInvalidPartialResumeRecord(path.basename(target), error);
    }
  }
  writeJsonAtomic(target, record);
  return { written: true, record };
}

/** Riscrive un record esistente (tentativo consumato). */
export function updatePartialResumeRecord(directory, section, rawRecord) {
  const record = normalizePartialResumeRecord(rawRecord, section);
  writeJsonAtomic(recordFilePath(directory, record.articleId), record);
  return record;
}

function readPartialResumeFile(file, section) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read partial publish resume record ${path.basename(file)}: ${error.message}`);
  }
  const record = normalizePartialResumeRecord(raw, section);
  if (recordFilePath(path.dirname(file), record.articleId) !== file) {
    throw new Error(`partial publish resume record ${path.basename(file)} does not match its article identity`);
  }
  return record;
}

/** Un record illeggibile non ferma la sezione: avviso su stderr, record scartato. */
export function warnInvalidPartialResumeRecord(name, error) {
  console.warn(`PARTIAL_RESUME_RECORD_INVALID file=${name} discarded: ${error?.message ?? error}`);
}

/**
 * I record di ripresa di una sezione. Un record illeggibile o invalido NON lancia
 * mai: si scarta quel solo record (`onInvalid`, di default un avviso su stderr) e
 * gli altri restano leggibili. E' la regola per OGNI chiamante: nessuno deve
 * ricordarsi di passare un gestore perche' un file rovinato non fermi la sezione.
 */
export function listPartialResumeRecords(directory, section, { onInvalid } = {}) {
  if (!directory || !fs.existsSync(directory)) return [];
  const report = typeof onInvalid === 'function' ? onInvalid : warnInvalidPartialResumeRecord;
  const records = [];
  for (const name of fs.readdirSync(directory).filter((candidate) => /^[a-f0-9]{64}\.json$/u.test(candidate))) {
    try {
      records.push(readPartialResumeFile(path.join(directory, name), section));
    } catch (error) {
      report(name, error);
    }
  }
  return records
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.articleId.localeCompare(b.articleId));
}

/**
 * I file temporanei che `writeJsonAtomic` lascia accanto ai record se un processo
 * muore fra la scrittura e il rename (`<sha256>.json.<pid>.<n>.tmp`). Non sono
 * record (la scansione li ignora), ma `git add -A` della cartella li metterebbe
 * nel commit: si tolgono PRIMA di ogni staging. Un solo scrittore per sezione per
 * volta, quindi nessun temporaneo vivo da rispettare. Restituisce i nomi tolti.
 */
export function removeStrayPartialResumeTempFiles(directory) {
  if (!directory || !fs.existsSync(directory)) return [];
  const removed = [];
  for (const name of fs.readdirSync(directory)) {
    if (!/^[a-f0-9]{64}\.json\.\d+\.\d+\.tmp$/u.test(name)) continue;
    try {
      fs.unlinkSync(path.join(directory, name));
      removed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

export function removePartialResumeRecord(directory, articleId) {
  try {
    fs.unlinkSync(partialResumeFilePath(directory, articleId));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** `expired` | `due` | `waiting` per un record all'istante `now`. */
export function partialResumeStatus(record, now = new Date()) {
  const nowMs = toMs(now);
  if (nowMs >= toMs(record.expiresAt) || record.attempts >= PARTIAL_RESUME_MAX_ATTEMPTS) return 'expired';
  return nowMs >= toMs(record.nextAttemptAt) ? 'due' : 'waiting';
}

/**
 * Consuma un tentativo PRIMA della chiamata (stessa regola delle bozze: un run
 * ucciso consuma il suo tentativo): attempts+1 e prossima scadenza fissata col
 * ritardo del tentativo successivo. Se il successivo cadrebbe oltre `expiresAt`
 * il record resta valido ma sara' chiuso al prossimo controllo.
 */
export function claimPartialResumeAttempt(record, now = new Date()) {
  if (partialResumeStatus(record, now) !== 'due') return null;
  const nowMs = toMs(now);
  const attempts = record.attempts + 1;
  return {
    ...record,
    attempts,
    updatedAt: new Date(nowMs).toISOString(),
    nextAttemptAt: new Date(nowMs + partialResumeDelayMs(attempts + 1)).toISOString(),
  };
}

/** Separa scaduti (da chiudere) e il primo record dovuto. */
export function resolvePartialResumeCandidate(records, now = new Date()) {
  const expired = [];
  let due = null;
  for (const record of records) {
    const status = partialResumeStatus(record, now);
    if (status === 'expired') expired.push(record);
    else if (status === 'due' && !due) due = record;
  }
  return { expired, due };
}

// ── «Aggiungi lingua»: la riga slug ESISTENTE ───────────────────────────────

const SLUG_VALUE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Aggiunge `locale: 'slug'` alla riga gia' presente di `articleId` nella mappa
 * slug (`modifyRouterTs` si limita ad appendere righe nuove). Idempotente: lo
 * stesso slug gia' presente restituisce la sorgente invariata; uno DIVERSO e'
 * un errore (una URL pubblicata non si cambia qui). La riga ricostruita ha le
 * lingue nell'ordine it, en, de, fr.
 */
export function addLocaleToSlugRow(source, articleId, locale, slug) {
  if (!TRANSLATION_LOCALES.includes(locale)) throw new Error(`addLocaleToSlugRow: unsupported locale "${locale}"`);
  if (typeof slug !== 'string' || !SLUG_VALUE_RE.test(slug)) throw new Error(`addLocaleToSlugRow: invalid slug for ${locale}`);
  const escapedId = articleId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const rowRe = new RegExp(`^([ \\t]*)'${escapedId}':[ \\t]*\\{([^}\\n]*)\\}(,?)[ \\t]*$`, 'mu');
  const match = rowRe.exec(source);
  if (!match) throw new Error(`addLocaleToSlugRow: no slug row for article "${articleId}"`);
  const fields = {};
  const fieldRe = /([a-z]{2}):[ \t]*'([^'\n]*)'/gu;
  let field;
  while ((field = fieldRe.exec(match[2])) !== null) fields[field[1]] = field[2];
  if (!fields.it) throw new Error(`addLocaleToSlugRow: row for "${articleId}" has no Italian slug`);
  if (fields[locale] === slug) return source;
  if (fields[locale] !== undefined) {
    throw new Error(`addLocaleToSlugRow: "${articleId}" already has a different ${locale} slug`);
  }
  fields[locale] = slug;
  const body = ARTICLE_LOCALES.filter((code) => fields[code] !== undefined)
    .map((code) => `${code}: '${fields[code]}'`)
    .join(', ');
  const row = `${match[1]}'${articleId}': { ${body} }${match[3]}`;
  return source.slice(0, match.index) + row + source.slice(match.index + match[0].length);
}

/** La riga slug di `articleId` come `{ locale: slug }` (vuoto se non c'e'). */
export function readSlugRow(source, articleId) {
  const escapedId = articleId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`^[ \\t]*'${escapedId}':[ \\t]*\\{([^}\\n]*)\\}`, 'mu').exec(source);
  if (!match) return {};
  const fields = {};
  const fieldRe = /([a-z]{2}):[ \t]*'([^'\n]*)'/gu;
  let field;
  while ((field = fieldRe.exec(match[1])) !== null) fields[field[1]] = field[2];
  return fields;
}
