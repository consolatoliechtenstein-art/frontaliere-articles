/**
 * cross-section-related-candidates.mjs — gli articoli delle ALTRE sezioni, letti
 * dall'API pubblicata, come input dei correlati cross-sezione (F6.3a).
 *
 * `engine/relatedArticlesIndex.ts` sceglie per parola chiave condivisa; qui si
 * decide solo CHI e' candidato: articoli con pagina canonica indicizzabile, in
 * ogni lingua in cui esiste davvero. Il confine col resto del sistema e' HTTP
 * (manifest, slugs, meta per lingua e sitemap della sezione): nessun import dal
 * repo del sito e nessuna lettura dei sorgenti delle altre sezioni.
 *
 * Indicizzabile = la `<loc>` e' nella sitemap della sezione. La sitemap esclude
 * gia' gli ombreggiati (canonical override, edizioni ritirate, articoli fuori
 * indice) e il gate di build impone che ogni `<loc>` sia self-canonical: e' la
 * fonte piu' stretta, e non si duplica la logica di esclusione.
 *
 * Costo: un solo `AbortController` e una sola scadenza per l'intero caricamento
 * (default 45 s), al massimo 6 richieste in volo, ogni documento letto una volta.
 * Il carico e' di decine di MB per render di sezione e l'API non pubblica ancora
 * un documento compatto: proposta in fondo al file, non implementata qui.
 *
 * Fail-open per costruzione: se l'API non risponde, la scadenza scatta o i
 * documenti non sono dello stesso commit, nessun candidato e un avviso. L'effetto e' l'assenza dei link
 * cross-sezione, mai un link verso una pagina non verificata.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishedArticleLocales, SECTION_PATHS } from './build-sitemap.mjs';
import { sectionLocalePagePredicate } from './corpus-sections.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const CROSS_SECTION_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
const SITE_ORIGIN = 'https://frontaliereticino.ch';
/** Scadenza complessiva del caricamento (tutte le richieste insieme), non per richiesta. */
export const DEFAULT_LOAD_TIMEOUT_MS = 45_000;
/** Richieste in volo contemporaneamente: l'API e' statica, ma non si apre un fan-out illimitato. */
export const MAX_CONCURRENT_FETCHES = 6;

const siteUrlPath = (raw) => {
  try {
    const url = new URL(String(raw).replace(/&amp;/g, '&'));
    return url.origin === SITE_ORIGIN ? url.pathname : null;
  } catch {
    return null; // non e' un URL: non e' un path indicizzabile
  }
};
/** Il percorso e' coerente con la lingua dichiarata: IT all'apex, le altre sotto `/<lingua>/`. */
const pathMatchesLocale = (locale, pathname) => {
  const foreign = CROSS_SECTION_LOCALES.filter((l) => l !== 'it').some((l) => pathname.startsWith(`/${l}/`));
  return locale === 'it' ? !foreign : pathname.startsWith(`/${locale}/`);
};

/**
 * Percorsi indicizzabili di una sitemap. Formato reale (build-sitemap.mjs): ogni
 * `<url>` ha una `<loc>` e gli alternate `<xhtml:link rel="alternate" hreflang href/>`
 * per it/en/de/fr e x-default. Le sezioni storiche emettono UNA `<loc>` (italiana)
 * per articolo e le altre lingue solo come alternate; le cantonali una `<loc>` per
 * lingua. Si raccolgono le `<loc>` e gli alternate, ma questi ultimi solo dentro un
 * `<url>` con `<loc>` valida, sullo stesso host, con hreflang in it/en/de/fr
 * (x-default escluso) e percorso coerente con la lingua dichiarata.
 */
export function sitemapLocPaths(xml) {
  const paths = new Set();
  for (const block of String(xml ?? '').matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const body = block[1];
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(body);
    const locPath = loc ? siteUrlPath(loc[1]) : null;
    if (locPath === null) continue;
    paths.add(locPath);
    for (const tag of body.matchAll(/<xhtml:link\b[^>]*>/g)) {
      const attr = (name) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag[0])?.[1];
      if (attr('rel') !== 'alternate') continue;
      const hreflang = attr('hreflang');
      const href = attr('href');
      if (!CROSS_SECTION_LOCALES.includes(hreflang) || href === undefined) continue;
      const altPath = siteUrlPath(href);
      if (altPath !== null && pathMatchesLocale(hreflang, altPath)) paths.add(altPath);
    }
  }
  return paths;
}

const metaField = (meta, id, field) => {
  const value = meta?.[`blog.article.${id}.${field}`];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

/**
 * Puro: costruisce i candidati di UNA sezione.
 * @param {{ name: string, paths?: Record<string,string>, registry: Array<{id: string, date?: string}>,
 *   slugMap: Record<string, Record<string,string>>, fallbackReasons?: object,
 *   hasLocalePage: (articleId: string, locale: string) => boolean (obbligatorio: regola «pagina emessa»),
 *   metaByLocale: Record<string, Record<string,string>>, indexablePaths: Set<string> }} section
 */
export function buildSectionCandidates(section) {
  const paths = section.paths ?? SECTION_PATHS[section.name];
  const candidates = [];
  for (const article of section.registry) {
    const published = publishedArticleLocales(article, paths, section.slugMap, new Set(), section.fallbackReasons, section.hasLocalePage);
    const locales = {};
    for (const { locale, prefix, slug } of published) {
      const href = `${prefix}${slug}/`;
      if (!section.indexablePaths.has(href)) continue;
      const title = metaField(section.metaByLocale[locale], article.id, 'title');
      if (!title) continue;
      locales[locale] = { title, excerpt: metaField(section.metaByLocale[locale], article.id, 'excerpt'), href };
    }
    if (Object.keys(locales).length === 0) continue;
    candidates.push({ articleId: article.id, section: section.name, datePub: article.date, indexable: true, locales });
  }
  return candidates;
}

/** Semaforo minimo: al massimo `max` funzioni in esecuzione, in ordine di arrivo. */
function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || queue.length === 0) return;
    active += 1;
    const { run, resolve, reject } = queue.shift();
    run().then(resolve, reject).finally(() => { active -= 1; next(); });
  };
  return (run) => new Promise((resolve, reject) => { queue.push({ run, resolve, reject }); next(); });
}

/**
 * Legge l'API pubblicata e restituisce i candidati di tutte le sezioni TRANNE
 * quella in resa. Lancia se i documenti non sono dello stesso commit, se un
 * documento non ha i byte che il manifest dichiara o se la scadenza complessiva
 * scatta: usare un insieme misto o troncato produrrebbe link verso pagine non
 * ancora (o non piu') vere.
 *
 * Legame al commit: registro e slugs portano il campo `commit`. Meta e sitemap
 * non lo espongono, ma `manifest.files[<nome>]` ne dichiara i byte: il testo
 * letto deve pesare esattamente quello, altrimenti viene da un'altra release.
 * Meta e sitemap, che decidono quali URL sono candidati, si verificano anche per
 * hash (`manifest.fileHashes`); registro e slugs, gia' legati al commit, per byte.
 * Un registro o slugs che il manifest non elenca e' accettato con un avviso.
 *
 * @param {object} opts
 * @param {string} opts.apiBase base dell'API pubblicata (senza slash finale)
 * @param {string} opts.currentSection sezione in resa, esclusa
 * @param {Array<{section: string, api: object}>} opts.sections `PUBLISHED_API_SECTIONS`
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {number} [opts.timeoutMs] scadenza complessiva (default 45 s)
 * @param {number} [opts.concurrency] richieste in volo (default e tetto 6)
 * @param {{warn: Function}} [opts.logger]
 * @param {string} [opts.root] radice del checkout dove leggere i corpi (default: questo repo)
 * @param {typeof sectionLocalePagePredicate} [opts.localePagePredicate] costruttore del predicato (iniettabile nei test)
 */
export async function loadPublishedCrossSectionCandidates({
  apiBase, currentSection, sections, fetchImpl = fetch,
  timeoutMs = DEFAULT_LOAD_TIMEOUT_MS, concurrency = MAX_CONCURRENT_FETCHES, logger = console,
  root = REPO_ROOT, localePagePredicate = sectionLocalePagePredicate,
}) {
  const base = String(apiBase).replace(/\/+$/, '');
  const controller = new AbortController();
  let expired = false;
  // La scadenza NON e' `unref`: e' l'unica cosa che puo' sbloccare un caricamento
  // appeso (fetch che non risponde). Con il timer `unref` e nessun altro handle
  // vivo, l'event loop si svuota con la promessa ancora pendente e il processo
  // esce senza che la scadenza scatti (`Promise resolution is still pending but
  // the event loop has already resolved`). `clearTimeout` nel `finally` lo libera.
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  const limit = createLimiter(Math.max(1, Math.min(MAX_CONCURRENT_FETCHES, concurrency)));
  const unlisted = [];
  const docs = new Map();
  let declaredBytes = null;
  let declaredHashes = null;

  const fetchText = (rel) => limit(async () => {
    const response = await fetchImpl(`${base}/${rel}`, {
      headers: { 'user-agent': 'frontaliere-articles-render/1.0 (cross-section related)' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${rel} -> HTTP ${response.status}`);
    const text = await response.text();
    return typeof text === 'string' ? text : JSON.stringify(text);
  });
  // Un documento una volta sola, per nome. I byte si confrontano col manifest; i
  // documenti che DECIDONO un URL (meta e sitemap, `bound`) devono inoltre
  // corrispondere all'hash SHA-256 che build-api.mjs pubblica in
  // `manifest.fileHashes`: la sola dimensione non distingue una copia stale di
  // pari lunghezza, che potrebbe riabilitare un URL escluso dalla release
  // corrente. Senza hash (manifest di una release precedente al trasporto, o
  // documento non elencato) il documento e' rifiutato, mai accettato per sola
  // dimensione: nessun candidato e un avviso nel log del render.
  const doc = (rel, kind = 'json', { bound = false } = {}) => {
    if (!docs.has(rel)) {
      const loaded = fetchText(rel).then((text) => {
        const declared = declaredBytes?.[rel];
        if (typeof declared === 'number') {
          const bytes = Buffer.byteLength(text, 'utf8');
          if (bytes !== declared) throw new Error(`${rel}: ${bytes} byte letti, il manifest ne dichiara ${declared}`);
        } else if (bound) {
          throw new Error(`${rel}: non elencato in manifest.files, impossibile verificarlo`);
        } else if (rel !== 'manifest.json') {
          unlisted.push(rel);
        }
        if (bound) {
          const expected = declaredHashes?.[rel];
          if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) {
            throw new Error(`${rel}: il manifest non pubblica un hash (manifest.fileHashes assente: release precedente al trasporto), documento rifiutato`);
          }
          const actual = createHash('sha256').update(text, 'utf8').digest('hex');
          if (actual !== expected) throw new Error(`${rel}: SHA-256 ${actual} diverso da quello del manifest ${expected}`);
        }
        return kind === 'text' ? text : JSON.parse(text);
      });
      // Un documento che fallisce mentre si attende un altro non e' un rifiuto non gestito.
      loaded.catch(() => {});
      docs.set(rel, loaded);
    }
    return docs.get(rel);
  };

  try {
    const manifest = await doc('manifest.json');
    if (!manifest?.commit) throw new Error('manifest.json senza commit');
    declaredBytes = manifest.files && typeof manifest.files === 'object' ? manifest.files : null;
    declaredHashes = manifest.fileHashes && typeof manifest.fileHashes === 'object' ? manifest.fileHashes : null;
    const wanted = sections.filter(({ section }) => section !== currentSection);
    // Tutto cio' che serve parte subito: il limitatore decide quante in volo.
    const slugsPromise = doc('slugs.json');
    const perSection = wanted.map(({ section: name, api }) => ({
      name, api,
      registry: doc(api.registry),
      meta: CROSS_SECTION_LOCALES.map((locale) => doc(api.metaFile(locale), 'json', { bound: true })),
      sitemap: doc(api.sitemap, 'text', { bound: true }),
    }));
    const slugsDoc = await slugsPromise;
    if (slugsDoc.commit !== manifest.commit) throw new Error('slugs.json non corrisponde al commit del manifest');

    const candidates = [];
    for (const { name, api, registry: registryPromise, meta, sitemap } of perSection) {
      const registry = await registryPromise;
      if (!Array.isArray(registry)) throw new Error(`${api.registry} non e' un array`);
      const rows = registry
        .filter((row) => row?.commit === manifest.commit && (api.family === null || row.section === name))
        .map((row) => ({ id: row.id, date: row.date }));
      const slugMap = api.family === null ? slugsDoc[api.slugsKey] : slugsDoc[api.slugsKey]?.[name];
      if (!slugMap || typeof slugMap !== 'object') throw new Error(`slugs.json senza mappa ${api.slugsKey} per ${name}`);
      const fallbackReasons = (api.family === null ? slugsDoc.fallbackReasons?.[api.slugsKey] : slugsDoc.fallbackReasons?.[api.slugsKey]?.[name]) ?? {};
      const metaByLocale = {};
      for (const [i, locale] of CROSS_SECTION_LOCALES.entries()) metaByLocale[locale] = await meta[i];
      const indexablePaths = sitemapLocPaths(await sitemap);
      // Regola «pagina emessa»: stessa costruzione della sitemap della sezione,
      // sui corpi del checkout (la sitemap pubblicata resta il filtro piu' stretto).
      const hasLocalePage = localePagePredicate(fs, path, root, name, { urlSlugs: slugMap });
      candidates.push(...buildSectionCandidates({ name, registry: rows, slugMap, fallbackReasons, hasLocalePage, metaByLocale, indexablePaths }));
    }
    if (unlisted.length) {
      logger.warn(`[cross-section-related] documenti non elencati in manifest.files, accettati senza controllo dei byte: ${[...new Set(unlisted)].join(', ')}`);
    }
    return candidates;
  } catch (error) {
    // Fermare le richieste ancora in volo: il risultato e' gia' perso.
    controller.abort();
    if (expired) throw new Error(`scadenza di ${timeoutMs} ms superata durante il caricamento dell'API pubblicata`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Il motore ha un punto d'ingresso per i candidati cross-sezione? (rilevamento, non versione) */
const ENGINE_PLUGIN = new URL('../../engine/ogPagesPlugin.ts', import.meta.url);
let engineSupport = null;
export function engineUsesCrossSectionCandidates({ readFile = (url) => fs.readFileSync(url, 'utf8') } = {}) {
  if (engineSupport !== null) return engineSupport;
  try {
    engineSupport = /\bcrossSectionCandidates\b/.test(readFile(ENGINE_PLUGIN));
  } catch {
    engineSupport = false;
  }
  return engineSupport;
}

/**
 * Per la pipeline di render: un solo caricamento per processo, fail-open con
 * avviso. `CROSS_SECTION_RELATED=0` lo spegne (nessun candidato, render invariato).
 * Il caricamento parte solo se il motore usa l'opzione `crossSectionCandidates`:
 * un merge del corpus prima del trasporto del motore non scarica nulla.
 * `CROSS_SECTION_RELATED_TIMEOUT_MS` regola la scadenza complessiva (default 45 s).
 */
let memo = null;
export async function crossSectionCandidatesForRender({
  currentSection, sections, apiBase, env = process.env, logger = console, fetchImpl, engineUses = engineUsesCrossSectionCandidates,
  loadOptions = {},
}) {
  if (env.CROSS_SECTION_RELATED === '0') return [];
  if (typeof engineUses === 'function' ? !engineUses() : !engineUses) return [];
  const key = `${currentSection}|${apiBase}`;
  if (memo?.key === key) return memo.value;
  let value = [];
  try {
    const timeoutMs = Number.parseInt(env.CROSS_SECTION_RELATED_TIMEOUT_MS ?? '', 10);
    value = await loadPublishedCrossSectionCandidates({
      apiBase, currentSection, sections, fetchImpl, logger, ...loadOptions,
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
    });
  } catch (error) {
    logger.warn(`[cross-section-related] nessun candidato, correlati solo della sezione: ${error.message}`);
  }
  memo = { key, value };
  return value;
}

/** Solo per i test. */
export function resetCrossSectionCandidatesMemo() {
  memo = null;
  engineSupport = null;
}

/*
 * Proposta (non implementata qui): un documento compatto `cross-section-index.json`
 * scritto da build-api.mjs accanto al manifest, con `commit` e, per sezione,
 * `[{ id, date, loc: { it: [slug, titolo, estratto], en: [...], ... } }]` per i soli
 * articoli presenti nella sitemap. Sostituirebbe registro, slugs, quattro meta e
 * sitemap per sezione (oggi decine di MB, ~45 richieste) con un file solo, gia'
 * legato al commit e privo di imageAlt e dei campi che qui non servono. Richiede
 * una voce in manifest.files, un gate di coerenza con la sitemap e l'aggiunta
 * all'allowlist dei documenti pubblici: e' un cambio di contratto HTTP.
 */
