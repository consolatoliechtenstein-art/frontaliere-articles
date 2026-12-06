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
  for (const locale of strip) {
    if (data.content) delete data.content[locale];
    if (data.slugs) delete data.slugs[locale];
    if (data.imageAlt && typeof data.imageAlt === 'object') delete data.imageAlt[locale];
  }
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
  if (fs.existsSync(target)) return { written: false, record: readPartialResumeFile(target, section) };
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

export function listPartialResumeRecords(directory, section, { onInvalid } = {}) {
  if (!directory || !fs.existsSync(directory)) return [];
  const records = [];
  for (const name of fs.readdirSync(directory).filter((candidate) => /^[a-f0-9]{64}\.json$/u.test(candidate))) {
    // Senza `onInvalid` un record rovinato lancia, come sempre; con `onInvalid`
    // si scarta SOLO quel record e gli altri restano leggibili.
    if (typeof onInvalid !== 'function') {
      records.push(readPartialResumeFile(path.join(directory, name), section));
      continue;
    }
    try {
      records.push(readPartialResumeFile(path.join(directory, name), section));
    } catch (error) {
      onInvalid(name, error);
    }
  }
  return records
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.articleId.localeCompare(b.articleId));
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
