/**
 * corpus-sections.mjs — le sezioni articolo viste dal PUBBLICATORE, derivate
 * dal core.
 *
 * Il core (`engine/shared/articleSectionCore.mjs`, mirrorato dal sito) dice
 * quali sezioni esistono e quali sono ATTIVE, e porta la tupla che tutti i
 * consumer condividono (registro, mappa slug, prefisso meta, cartella corpi,
 * `kind`, `shardKey`). Questo modulo aggiunge solo cio' che il core non porta
 * perche' e' del corpus: i nomi degli export TypeScript che `build-api.mjs`
 * legge, i file di canonical override, e i NOMI della superficie pubblicata in
 * `dist/api/` (`articles.json`, `meta-ch-<loc>.json`, `slugs.json.swiss`, …).
 *
 * Prima di questo modulo ogni consumer del corpus — build-api, la sitemap, i
 * pavimenti, l'indice runtime, il refresh dell'hub, il fast-publish — teneva la
 * propria copia scritta a mano di `frontaliere`/`svizzera`. Accendere una
 * sezione nel core non arrivava a nessuna di quelle copie (AGENTS.md #6).
 *
 * ── Due strati, due domande diverse ────────────────────────────────────────
 *
 *   - `sectionSourceSurfaces(id)`: DOVE vive la sezione nei sorgenti. Vale per
 *     QUALSIASI sezione nota al core, attiva o no, perche' e' pura
 *     derivazione del core + `corpusPath()`: per una sezione cantonale non
 *     ancora generata i file semplicemente non esistono, ed e' un'assenza
 *     legittima che i pavimenti trattano come «sezione nuova, floor 0».
 *   - `sectionApiSurfaces(id)`: COME si chiama la sezione nella superficie
 *     pubblicata. Due forme:
 *       · superficie PROPRIA (`frontaliere`, `national`): i nomi storici che
 *         il sito legge (`articles.json`, `meta-ch-<loc>.json`, …), uno per
 *         sezione. `API_SECTIONS` elenca SOLO queste, come prima.
 *       · superficie di FAMIGLIA (`canton`, P7 del piano «sezioni cantonali»):
 *         le sezioni della famiglia condividono UN registro aggregato
 *         (`canton-articles.json`, una riga per articolo con la sua
 *         `section`), UN meta per locale (`meta-canton-<loc>.json`) e UNA
 *         chiave di `slugs.json` (`cantons`, annidata per sezione); la sola
 *         superficie per sezione e' la sitemap `sitemap-articles-<id>.xml`,
 *         servita dal Worker solo mentre la sezione e' `live`.
 *         `FAMILY_API_SECTIONS` elenca le sezioni ATTIVE di questa forma: con
 *         la lista attiva di oggi e' vuota, quindi niente di cio' viene
 *         emesso e `dist/api` resta quello di prima.
 *     Il feed RSS di una sezione cantonale NON e' qui: e' dell'engine
 *     (`rssFeeds.mjs`, profilo per tipo), che arriva col mirror.
 *
 * Solo builtin Node (regola di `scripts/ci/**` e `scripts/lib/**`): il core e
 * `corpus-paths.mjs` sono moduli puri.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTICLE_SECTION_CORE_ALL,
  ARTICLE_SECTION_CORE_LIST,
  activeArticleSections,
  articleSectionEntry,
  configureActiveCantonSections,
} from '../../engine/shared/articleSectionCore.mjs';
import { corpusPath } from '../../generator/scripts/lib/corpus-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadCorpusCantonProfiles() {
  return JSON.parse(readFileSync(path.join(ROOT, 'generator/data/canton-sections.json'), 'utf8'));
}

/**
 * L'attivazione delle sezioni e' un dato del corpus, non del registro servito.
 * `sections/registry.json` decide solo draft/live/retired; qui si legge il
 * profilo editoriale che il bootstrap passa al core mirrorato.
 */
function enabledCantonCodes(profiles = loadCorpusCantonProfiles()) {
  if (!profiles || !Array.isArray(profiles.cantons)) {
    throw new Error('canton-sections.json: manca l\'array cantons');
  }
  const codes = [];
  for (const profile of profiles.cantons) {
    if (!profile || typeof profile !== 'object') {
      throw new Error('canton-sections.json: voce cantone non valida');
    }
    if (typeof profile.code !== 'string' || typeof profile.section !== 'string') {
      throw new Error('canton-sections.json: code e section sono obbligatori');
    }
    if (typeof profile.enabled !== 'boolean') {
      throw new Error(`canton-sections.json: enabled non booleano per ${profile.section}`);
    }
    const core = ARTICLE_SECTION_CORE_ALL[profile.section];
    if (!core || core.kind !== 'canton' || core.canton !== profile.code) {
      throw new Error(`canton-sections.json: ${profile.section}/${profile.code} non corrisponde al core cantonale`);
    }
    if (profile.enabled) codes.push(profile.code);
  }
  // Il core riordina sempre le sezioni secondo la sua tabella canonica
  // (BASILEA precede BE, anche se il profilo storico mantiene BE prima).
  // Restituiamo lo stesso ordine perche' il bootstrap e i consumer non
  // possano osservare lo stesso insieme con due sequenze diverse.
  const enabled = new Set(codes);
  return Object.freeze(
    Object.values(ARTICLE_SECTION_CORE_ALL)
      .filter((entry) => entry.kind === 'canton' && enabled.has(entry.canton))
      .map((entry) => entry.canton),
  );
}

/** Codici cantonali `enabled: true`: la sola sorgente dell'attivazione D22. */
export const CORPUS_ACTIVE_CANTON_CODES = enabledCantonCodes();

/** Vista attiva del core per gli host del corpus; non leggere il core attivo altrove. */
export function activeCorpusCoreEntries() {
  return activeArticleSections();
}

/** Mappa attiva condivisa da gate, generatori e superfici. */
export function activeCorpusCoreMap() {
  return Object.fromEntries(activeCorpusCoreEntries().map((entry) => [entry.section, entry]));
}

/**
 * Configura l'engine una sola volta all'avvio del processo e aggiorna le viste
 * derivate. Il core rifiuta una riconfigurazione diversa dopo la prima lettura.
 */
export function configureCorpusActiveSections() {
  configureActiveCantonSections([...CORPUS_ACTIVE_CANTON_CODES]);
  refreshActiveSectionViews(true);
  return activeCorpusCoreEntries();
}

/** Le locali di ogni sezione: un file meta e una cartella corpi per locale. */
export const SECTION_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);

/**
 * Cio' che il corpus sa di un tipo di sezione e il core no. `canonicalOverrides`
 * e' il file letto dalla sitemap (ombre self-canonical); `retiredDailyEditions`
 * dice se la sezione pubblica le edizioni quotidiane che la sitemap ritira.
 * Le sezioni cantonali non hanno override ne' edizioni quotidiane.
 */
const KIND_SOURCE_PROFILES = Object.freeze({
  frontaliere: Object.freeze({
    registryExport: 'ARTICLES',
    reverseExport: 'REVERSE_BLOG',
    fallbackReasonsExport: 'BLOG_SLUG_FALLBACK_REASONS',
    canonicalOverrides: 'engine/shared/frontaliere-article-canonical-overrides.json',
    retiredDailyEditions: true,
  }),
  national: Object.freeze({
    registryExport: 'SWISS_ARTICLES',
    reverseExport: 'REVERSE_SWISS',
    fallbackReasonsExport: 'SWISS_SLUG_FALLBACK_REASONS',
    canonicalOverrides: 'content/swiss-article-canonical-overrides.json',
    retiredDailyEditions: false,
  }),
  canton: Object.freeze({
    // I nomi degli export che create-article scrive per una sezione cantonale
    // (`cantonSectionSkeletons` del profilo cantonale di create-article, P6b):
    // stesso registro `Article[]` delle storiche, mappa slug senza inversa.
    // generator/tests/section-registry.test.mjs li confronta con quel
    // generatore quando e' sul ramo, perche' uno scarto qui pubblicherebbe
    // una famiglia vuota da un registro pieno.
    registryExport: 'CANTON_ARTICLES',
    reverseExport: null,
    fallbackReasonsExport: 'CANTON_SLUG_FALLBACK_REASONS',
    canonicalOverrides: null,
    retiredDailyEditions: false,
  }),
});

/**
 * I nomi della superficie pubblicata PROPRIA, per tipo. Sono un CONTRATTO col
 * sito (il pull dell'API nel repo del sito, `reconcile-article-shards.mjs`,
 * `announced-surface.mjs`): non si derivano, si dichiarano una volta qui.
 * `canton` non e' qui: pubblica in superfici di famiglia (sotto).
 */
const KIND_API_PROFILES = Object.freeze({
  frontaliere: Object.freeze({
    registry: 'articles.json',
    metaPrefix: 'meta',
    slugsKey: 'blog',
    reverseKey: 'blogReverse',
    counter: 'articles',
    sitemap: 'sitemap-blog.xml',
    sitemapCounter: 'sitemapBlogUrls',
  }),
  national: Object.freeze({
    registry: 'swiss-articles.json',
    metaPrefix: 'meta-ch',
    slugsKey: 'swiss',
    reverseKey: 'swissReverse',
    counter: 'swissArticles',
    sitemap: 'sitemap-blog-ch.xml',
    sitemapCounter: 'sitemapBlogChUrls',
  }),
});

/**
 * I nomi della superficie pubblicata di FAMIGLIA, per tipo (vedi l'header).
 * `family` e' l'id della famiglia; `sitemapFile(id)` la sola superficie per
 * sezione. Come quelli propri, sono un contratto: il Worker del sito serve
 * `/sitemap-articles-<canton-id>.xml` da `edge/` con una regola sola
 * (`corpusEdgeFileForPath` in infra/cloudflare-worker/locale-router.js), e il
 * blocco di navigazione del sito leggera' i nomi aggregati.
 */
const KIND_FAMILY_API_PROFILES = Object.freeze({
  canton: Object.freeze({
    family: 'canton',
    registry: 'canton-articles.json',
    metaPrefix: 'meta-canton',
    slugsKey: 'cantons',
    reverseKey: null,
    counter: 'cantonArticles',
    sitemapCounter: 'sitemapCantonUrls',
    sitemapFile: (id) => `sitemap-articles-${id}.xml`,
  }),
});

/**
 * Come si applicano i pavimenti anti-troncamento a un tipo di sezione.
 *
 *   - `section`: ogni sezione ha il SUO pavimento, e una sezione vuota e'
 *     l'assenza del riferimento (corpus non materializzato), quindi un rifiuto.
 *     E' la regola delle due sezioni storiche, invariata.
 *   - `family`: una sezione nuova parte legittimamente da zero articoli, quindi
 *     il suo pavimento proprio e' 0 e una sitemap o un feed vuoti NON sono un
 *     rifiuto; il troncamento si giudica sulla famiglia nel suo insieme
 *     (somma dei sorgenti contro somma degli emessi). Senza questa regola
 *     accendere un cantone a 0 articoli romperebbe `publish-api` per tutti.
 */
export const KIND_FLOOR_POLICY = Object.freeze({
  frontaliere: 'section',
  national: 'section',
  canton: 'family',
});

function ownProfile(table, kind, what, id) {
  const profile = Object.prototype.hasOwnProperty.call(table, kind) ? table[kind] : undefined;
  if (!profile) throw new Error(`${what}: nessun profilo per il tipo "${kind}" (sezione "${id}")`);
  return profile;
}

/**
 * Dove vive una sezione nei sorgenti di QUESTO repo. Accetta qualunque id del
 * core (attivo o no) e lancia su un id sconosciuto: un refuso non deve ricadere
 * sui file di un'altra sezione.
 *
 * @param {string} id
 */
export function sectionSourceSurfaces(id) {
  const core = articleSectionEntry(id);
  const profile = ownProfile(KIND_SOURCE_PROFILES, core.kind, 'sectionSourceSurfaces', id);
  const metaPrefix = corpusPath(`services/locales/${core.metaPrefix}`);
  const bodyDir = corpusPath(`services/locales/${core.bodyDir}`);
  return Object.freeze({
    section: core.section,
    kind: core.kind,
    shardKey: core.shardKey,
    floorPolicy: KIND_FLOOR_POLICY[core.kind],
    registryFile: corpusPath(core.registryFile),
    slugFile: corpusPath(core.slugDataFile),
    slugExport: core.slugConst,
    /** `content/blog-meta-ch` — il file di una locale e' `${metaPrefix}-${loc}.ts`. */
    metaPrefix,
    metaFile: (locale) => `${metaPrefix}-${locale}.ts`,
    /** `content/blog-body-ch` — il corpo e' `${bodyDir}/${loc}/${id}.ts`. */
    bodyDir,
    ...profile,
  });
}

/**
 * I nomi pubblicati di una sezione: la superficie propria del suo tipo, o
 * quella della sua famiglia (con `family` valorizzato e `sitemap` gia' risolta
 * per la sezione). Lancia per un tipo senza nessuno dei due profili:
 * pubblicarla con nomi improvvisati, o saltarla, sarebbe un set troncato che
 * nessun gate vede.
 *
 * @param {string} id
 */
export function sectionApiSurfaces(id) {
  const core = articleSectionEntry(id);
  if (Object.prototype.hasOwnProperty.call(KIND_API_PROFILES, core.kind)) {
    const api = KIND_API_PROFILES[core.kind];
    return Object.freeze({
      section: core.section,
      kind: core.kind,
      family: null,
      ...api,
      metaFile: (locale) => `${api.metaPrefix}-${locale}.json`,
    });
  }
  if (Object.prototype.hasOwnProperty.call(KIND_FAMILY_API_PROFILES, core.kind)) {
    const { sitemapFile, ...api } = KIND_FAMILY_API_PROFILES[core.kind];
    return Object.freeze({
      section: core.section,
      kind: core.kind,
      ...api,
      sitemap: sitemapFile(core.section),
      metaFile: (locale) => `${api.metaPrefix}-${locale}.json`,
    });
  }
  throw new Error(
    `sezione "${id}" (tipo ${core.kind}) senza superficie API: nessun profilo pubblicato, ne' proprio ne' di ` +
      'famiglia, per questo tipo. Rifiuto di pubblicare un set che non la contiene.',
  );
}

/**
 * Il layout del corpus che `engine/rssFeeds.mjs` usa per una sezione con
 * superficie PROPRIA, letto direttamente dalla radice del repo: chunk SEO in
 * `content/seo`, meta e corpi in `content`, mappa slug in `content/`. E' il
 * layout di sempre delle due sezioni storiche. Le sezioni di famiglia non
 * passano di qui: il loro chunk SEO ha un altro nome nel corpus, e si leggono
 * attraverso la vista di scripts/lib/engine-corpus-view.mjs.
 */
export function sectionRssLayout(id) {
  const source = sectionSourceSurfaces(id);
  return Object.freeze({
    seoDir: corpusPath('services/seo'),
    localesDir: corpusPath('services/locales'),
    slugDir: source.slugFile.slice(0, source.slugFile.lastIndexOf('/')),
  });
}

/** True se il tipo della sezione ha una superficie API (propria o di famiglia). */
export function hasApiSurfaces(id) {
  const { kind } = articleSectionEntry(id);
  return (
    Object.prototype.hasOwnProperty.call(KIND_API_PROFILES, kind) ||
    Object.prototype.hasOwnProperty.call(KIND_FAMILY_API_PROFILES, kind)
  );
}

/** True se la sezione pubblica in superfici PROPRIE (i nomi storici). */
export function hasOwnApiSurfaces(id) {
  return Object.prototype.hasOwnProperty.call(KIND_API_PROFILES, articleSectionEntry(id).kind);
}

/**
 * Le sezioni ATTIVE, nell'ordine del core (frontaliere, svizzera, poi i
 * cantoni accesi): la sola lista da iterare per decidere cosa costruire.
 * @param {Array<{section: string}>} [coreList]
 */
export function activeSourceSections(coreList = activeCorpusCoreEntries()) {
  return coreList.map((core) => sectionSourceSurfaces(core.section));
}

/** Gli export restano riferimenti stabili: il bootstrap li aggiorna in place. */
export const CORPUS_SECTIONS = [];

/**
 * Le sezioni attive pubblicabili (superficie propria o di famiglia), con
 * sorgenti e nomi pubblicati, nell'ordine del core. Le sezioni senza nessun
 * profilo API non sono qui e non spariscono in silenzio:
 * `assertActiveSectionsPublishable` le rifiuta.
 * @param {Array<{section: string}>} [coreList]
 */
export function publishedApiSections(coreList = activeCorpusCoreEntries()) {
  return coreList
    .filter((core) => hasApiSurfaces(core.section))
    .map((core) => Object.freeze({ ...sectionSourceSurfaces(core.section), api: sectionApiSurfaces(core.section) }));
}

/** Tutte le sezioni attive pubblicate: le storiche, poi le sezioni di famiglia accese. */
export const PUBLISHED_API_SECTIONS = [];

/**
 * Le sezioni attive con superficie API PROPRIA (oggi frontaliere e svizzera,
 * con i loro nomi storici). E' l'elenco che i consumer storici iterano — i
 * pavimenti per contatore, la riconciliazione degli shard — e resta tale
 * anche quando un cantone si accende: una sezione di famiglia non ha un
 * contatore suo in `manifest.counts`.
 */
export const API_SECTIONS = [];

/**
 * Le sezioni attive che pubblicano in una superficie di famiglia (oggi: le
 * cantonali accese nel core; con la lista attiva di oggi, nessuna).
 */
export const FAMILY_API_SECTIONS = [];

function replaceArrayContents(target, values) {
  target.splice(0, target.length, ...values);
}

function refreshActiveSectionViews(configured = false) {
  const coreList = configured ? activeCorpusCoreEntries() : ARTICLE_SECTION_CORE_LIST;
  const corpusSections = activeSourceSections(coreList);
  const publishedSections = publishedApiSections(coreList);
  replaceArrayContents(CORPUS_SECTIONS, corpusSections);
  replaceArrayContents(PUBLISHED_API_SECTIONS, publishedSections);
  replaceArrayContents(API_SECTIONS, publishedSections.filter((section) => section.api.family === null));
  replaceArrayContents(FAMILY_API_SECTIONS, publishedSections.filter((section) => section.api.family !== null));
}

// Default sicuro per i consumer che importano il modulo fuori da un entrypoint
// host. Gli entrypoint di produzione importano `host/cantonSectionsBootstrap`
// prima di qualsiasi consumer dell'engine e rifanno questa vista dopo l'iniezione.
refreshActiveSectionViews();

/**
 * Le famiglie accese, ciascuna con le sue sezioni attive nell'ordine del core:
 * `[{ family: 'canton', api: <nomi aggregati>, sections: [...] }]`.
 * @param {ReadonlyArray<{section: string, api: {family: string | null}}>} [sections]
 */
export function activeApiFamilies(sections = FAMILY_API_SECTIONS) {
  const byFamily = new Map();
  for (const section of sections) {
    if (section.api.family === null) continue;
    if (!byFamily.has(section.api.family)) byFamily.set(section.api.family, { family: section.api.family, api: section.api, sections: [] });
    byFamily.get(section.api.family).sections.push(section);
  }
  return [...byFamily.values()];
}

/** Lancia se una sezione attiva non ha nomi pubblicati (vedi `sectionApiSurfaces`). */
export function assertActiveSectionsPublishable(coreList = activeCorpusCoreEntries()) {
  for (const core of coreList) sectionApiSurfaces(core.section);
  return true;
}

/**
 * La sezione ATTIVA che possiede il file di corpo `content/<bodyDir>/<loc>/<id>.ts`,
 * oppure null se il path non e' un corpo di nessuna sezione attiva. Il match e'
 * sul segmento intero: `content/blog-body/…` non deve catturare
 * `content/blog-body-ch/…`.
 *
 * @param {string} rel path relativo alla radice del repo
 * @param {Array<{section: string}>} [coreList]
 * @returns {{section: string, id: string, locale: string} | null}
 */
export function sectionForBodyPath(rel, coreList = activeCorpusCoreEntries()) {
  const m = /^(content\/[^/]+)\/([a-z]{2})\/([^/]+)\.ts$/.exec(String(rel ?? ''));
  if (!m) return null;
  const [, dir, locale, id] = m;
  if (!SECTION_LOCALES.includes(locale)) return null;
  const owner = activeSourceSections(coreList).find((s) => s.bodyDir === dir);
  return owner ? { section: owner.section, id, locale } : null;
}

// ── Pagina emessa per lingua ────────────────────────────────────────────────
//
// Il sito pubblica anche articoli con lingue parziali: italiano piu' le lingue
// verificate. Una lingua mancante non ha pagina, link, feed ne' hreflang. Chi
// ELENCA o ANNUNCIA pagine (le pagine d'archivio e le URL delle sitemap, le
// card dell'hub di refresh-hub-landing, le pagine di release delle sezioni)
// deve usare la stessa regola dell'emettitore
// (`engine/shared/articleReaderSource.mjs`), altrimenti annuncia o linka pagine
// che non esistono. Regola «pagina emessa»:
//   - la riga della mappa slug dell'articolo ha lo slug di quella lingua
//     (non vuoto);
//   - se la lingua non e' `it`, esiste anche il corpo di quella lingua, a meno
//     che l'albero non abbia NESSUN corpo (checkout senza il corpus: non si
//     puo' giudicare e resta la regola dello slug). Un albero con corpi e'
//     completo: un articolo senza il corpo della lingua non ha la pagina, anche
//     quando non ha corpo in nessuna lingua. L'italiano resta sullo slug: la
//     pagina IT nasce dalla voce SEO, con o senza corpo;
//   - un articolo dell'ELENCO CHIUSO dei legacy
//     (`engine/shared/legacy-fallback-body-articles.json`: nessun corpo in
//     nessuna lingua, serviti dal renderer di ripiego, pagine vive) segue lo
//     slug in tutte le lingue: toglierle e' una decisione del proprietario.
//     Se il file dell'elenco MANCA (engine di main, prima che l'elenco arrivi)
//     vale la regola precedente: ogni articolo senza corpo in nessuna lingua
//     resta sullo slug, quindi nessuna pagina viva sparisce prima dell'elenco;
//   - un articolo SENZA riga nella mappa slug non e' descritto dal registro:
//     resta incluso, come fanno gli emettitori d'archivio (nessun cambio per
//     dati completi).
// Implementata qui e non importata da `engine/shared/articleReaderSource.mjs`
// perche' quell'export esiste solo nell'engine del lockstep piu' recente: serve
// con l'engine di main e con quello nuovo. Il predicato e' lo stesso, riga per
// riga (stesso significato degli argomenti). Questo modulo e' gia' un input di
// entrambi i publisher, cosi' la regola non aggiunge un file fuori dai loro
// filtri.

/**
 * Stessa funzione di `isArticleLocalePageEmitted` dell'engine: serve lo slug
 * della lingua E il corpo di quella lingua; lo slug da solo vale solo per un
 * albero senza alcun corpo o per un articolo dell'elenco legacy.
 *
 * @param {string | undefined} slug
 * @param {boolean} hasLocaleBody l'articolo ha il corpo in questa lingua
 * @param {boolean} treeHasBodies l'albero ha almeno un corpo, in qualunque lingua
 * @param {boolean} [isLegacyFallback] l'articolo e' nell'elenco chiuso dei legacy
 * @returns {boolean}
 */
export function isArticleLocalePageEmitted(slug, hasLocaleBody, treeHasBodies, isLegacyFallback = false) {
  if (typeof slug !== 'string' || slug.trim().length === 0) return false;
  return hasLocaleBody || !treeHasBodies || isLegacyFallback;
}

/** L'elenco chiuso dei legacy, mirrorato dal sito sotto `engine/shared/`. */
export const LEGACY_FALLBACK_BODY_ARTICLES_FILE = path.join(ROOT, 'engine', 'shared', 'legacy-fallback-body-articles.json');

/** Un id d'articolo canonico: minuscole, cifre e trattini, senza spazi ai bordi. */
const CANONICAL_ARTICLE_ID_RE = /^[a-z0-9-]+$/;

/**
 * Gli id dell'elenco legacy, stesso contratto di `readLegacyFallbackBodyArticleIds`
 * dell'engine, ma con una differenza voluta sull'assenza: qui il file puo'
 * mancare (engine di main, prima del lockstep) e il lettore restituisce `null`,
 * NON un elenco vuoto. `null` significa «nessun elenco: vale la regola
 * PRECEDENTE», cioe' ogni articolo senza corpo in nessuna lingua resta sullo
 * slug (vedi `isLegacyFallbackArticle`); un elenco vuoto toglierebbe le pagine
 * vive dei legacy prima che l'elenco arrivi. Un file presente ma malformato, o
 * con un id non canonico (spazi ai bordi, caratteri fuori da `[a-z0-9-]`), e'
 * un errore: un id che non combacia con nessun articolo toglierebbe pagine vive.
 * L'avviso del file assente va su stderr (`console.warn`): lo stdout di un test
 * e' la pipe dei frame del runner, e quello di uno script puo' essere un output
 * letto da altri.
 *
 * @param {{ file?: string, log?: (line: string) => void }} [options]
 * @returns {ReadonlySet<string> | null} `null` se il file manca
 */
export function readLegacyFallbackBodyArticleIds({ file = LEGACY_FALLBACK_BODY_ARTICLES_FILE, log = console.warn } = {}) {
  if (!existsSync(file)) {
    log(`[corpus-sections] ${path.relative(ROOT, file)} assente (engine senza elenco legacy): vale la regola precedente, ogni articolo senza corpo in nessuna lingua resta sullo slug`);
    return null;
  }
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (!parsed || !Array.isArray(parsed.articles)) {
    throw new Error(`${path.relative(ROOT, file)}: manca l'array \`articles\``);
  }
  const ids = new Set();
  for (const row of parsed.articles) {
    if (typeof row?.id !== 'string' || !row.id.trim() || typeof row?.reason !== 'string' || !row.reason.trim()) {
      throw new Error(`${path.relative(ROOT, file)}: riga senza id/reason: ${JSON.stringify(row)}`);
    }
    if (row.id !== row.id.trim() || !CANONICAL_ARTICLE_ID_RE.test(row.id)) {
      throw new Error(`${path.relative(ROOT, file)}: id non canonico ${JSON.stringify(row.id)} (solo [a-z0-9-], senza spazi ai bordi)`);
    }
    if (ids.has(row.id)) throw new Error(`${path.relative(ROOT, file)}: id duplicato ${row.id}`);
    ids.add(row.id);
  }
  return ids;
}

/** @type {ReadonlySet<string> | null | undefined} */
let defaultLegacyIds;
/** L'elenco del checkout (`null` se il file manca), letto una volta per processo (e loggato una volta). */
function defaultLegacyFallbackIds() {
  if (defaultLegacyIds === undefined) defaultLegacyIds = readLegacyFallbackBodyArticleIds();
  return defaultLegacyIds;
}

/**
 * Presenza dei corpi: un elenco di directory per lingua, non una lettura per
 * articolo. Il file di corpo si chiama `<articleId>.ts` (1:1 con l'id, come
 * assume il fast path dell'engine). Una cartella assente vale insieme vuoto.
 * Il predicato restituito porta `treeHasBodies`: falso solo se nessuna lingua
 * ha un corpo (albero sparse senza corpus), e `locales`: le lingue con cui e'
 * stato costruito. E' l'UNICA fonte dell'insieme di lingue su cui si decide se
 * un articolo ha un corpo in qualche lingua (`isLegacyFallbackArticle`): un
 * `hasBody` costruito su un insieme diverso da `SECTION_LOCALES` non puo'
 * divergere dalla regola.
 *
 * @param {{ readdirSync: Function }} fs
 * @param {{ join: Function }} np
 * @param {string} root
 * @param {string} bodyDir cartella dei corpi della sezione, relativa a `root`
 * @param {readonly string[]} locales
 * @returns {((locale: string, articleId: string) => boolean) & { treeHasBodies: boolean, locales: readonly string[] }}
 */
export function createBodyPresence(fs, np, root, bodyDir, locales) {
  /** @type {Map<string, Set<string>>} */
  const ids = new Map();
  for (const locale of locales) {
    const set = new Set();
    let files = [];
    try {
      files = fs.readdirSync(np.join(root, bodyDir, locale));
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
    for (const file of files) {
      if (typeof file === 'string' && file.endsWith('.ts')) set.add(file.slice(0, -'.ts'.length));
    }
    ids.set(locale, set);
  }
  const hasBody = (locale, articleId) => ids.get(locale)?.has(articleId) ?? false;
  hasBody.treeHasBodies = [...ids.values()].some((set) => set.size > 0);
  hasBody.locales = Object.freeze([...locales]);
  return hasBody;
}

/**
 * L'articolo e' un legacy (resta sullo slug in ogni lingua)? Con l'elenco
 * presente: e' nell'elenco. Senza elenco (`null`, file assente): e' ogni
 * articolo senza corpo in nessuna lingua, che e' la regola di main prima di
 * questa PR.
 *
 * @param {string} articleId
 * @param {(locale: string, articleId: string) => boolean} hasBody
 * @param {ReadonlySet<string> | null} legacyIds
 * @returns {boolean}
 */
function isLegacyFallbackArticle(articleId, hasBody, legacyIds) {
  if (legacyIds) return legacyIds.has(articleId);
  // Le lingue sono quelle con cui `hasBody` e' stato costruito (`hasBody.locales`):
  // una sola fonte. Una funzione qualunque, senza `locales`, usa le lingue di sezione.
  const locales = Array.isArray(hasBody.locales) ? hasBody.locales : SECTION_LOCALES;
  return !locales.some((locale) => hasBody(locale, articleId));
}

/**
 * Se l'articolo ha la pagina in `locale`. Un `hasBody` senza `treeHasBodies`
 * (una funzione qualunque) conta come albero con corpi: la regola rigorosa.
 * `legacyIds` e' l'elenco chiuso dei legacy (default: il file del checkout).
 * `null` (file assente) = regola precedente: un articolo senza corpo in nessuna
 * lingua conta come legacy e resta sullo slug.
 *
 * @param {string} articleId
 * @param {string} locale
 * @param {Readonly<Record<string, Partial<Record<string, string>>>>} urlSlugs mappa slug della sezione
 * @param {((locale: string, articleId: string) => boolean) & { treeHasBodies?: boolean }} hasBody
 * @param {ReadonlySet<string> | null} [legacyIds]
 * @returns {boolean}
 */
export function articleHasLocalePage(articleId, locale, urlSlugs, hasBody, legacyIds = defaultLegacyFallbackIds()) {
  const row = urlSlugs?.[articleId];
  if (!row) return true;
  if (locale === 'it') return isArticleLocalePageEmitted(row[locale], true, true);
  return isArticleLocalePageEmitted(
    row[locale],
    hasBody(locale, articleId),
    hasBody.treeHasBodies !== false,
    isLegacyFallbackArticle(articleId, hasBody, legacyIds),
  );
}

/**
 * La stessa regola, per chi legge SOLO la riga della mappa slug e non ha i corpi
 * sotto mano (la release di una sezione letta da git, il gate prima di accendere
 * una sezione, il riconciliatore delle landing). Il corpo di una lingua nasce
 * insieme al suo slug (`create-article`, «aggiungi lingua»), quindi qui basta lo
 * slug: una riga SENZA lo slug di quella lingua non ha pagina, ne' link, ne'
 * hreflang, e la URL ripiegata sull'id di chi non guarda la riga e' una 404.
 * Un articolo senza riga resta incluso, come in `articleHasLocalePage`.
 *
 * @param {Partial<Record<string, string>> | undefined} row riga della mappa slug
 * @param {string} locale
 * @returns {boolean}
 */
export function articleRowHasLocale(row, locale) {
  if (!row) return true;
  // Il corpo nasce con lo slug: qui la lingua c'e' se c'e' il suo slug.
  return isArticleLocalePageEmitted(row[locale], true, true);
}

/**
 * Il predicato «pagina emessa» di UNA sezione: `(articleId, locale) => boolean`.
 * E' l'unico costruttore: sitemap storica e di famiglia, candidati news, indice
 * discovery e candidati cross-sezione lo chiamano tutti, cosi' nessuno di loro
 * puo' dimenticare la regola della pagina. Usa `createBodyPresence` con la
 * cartella dei corpi della sezione (`sectionSourceSurfaces(sectionId).bodyDir`) e
 * `articleHasLocalePage` con la mappa slug della sezione, che il chiamante ha
 * gia' (modulo TS in build-api, `slugs.json` pubblicato altrove: questo modulo
 * non importa TypeScript). Un solo elenco di corpi per predicato, letto alla
 * costruzione. I job di pubblicazione girano su checkout completo e sono
 * one-shot; su un checkout sparse con pochi corpi l'esito non e' rappresentativo
 * per costruzione (e `treeHasBodies` e' falso solo se non ne esiste nessuno).
 *
 * @param {{ readdirSync: Function }} fs
 * @param {{ join: Function }} np
 * @param {string} root
 * @param {string} sectionId
 * @param {{ urlSlugs: Readonly<Record<string, Partial<Record<string, string>>>>,
 *   legacyIds?: ReadonlySet<string> | null, locales?: readonly string[] }} options
 * @returns {(articleId: string, locale: string) => boolean}
 */
export function sectionLocalePagePredicate(fs, np, root, sectionId, { urlSlugs, legacyIds, locales = SECTION_LOCALES } = {}) {
  if (!urlSlugs || typeof urlSlugs !== 'object') {
    throw new TypeError(`sectionLocalePagePredicate(${sectionId}): urlSlugs (la mappa slug della sezione) e' obbligatorio`);
  }
  const hasBody = createBodyPresence(fs, np, root, sectionSourceSurfaces(sectionId).bodyDir, locales);
  return (articleId, locale) => (legacyIds === undefined
    ? articleHasLocalePage(articleId, locale, urlSlugs, hasBody)
    : articleHasLocalePage(articleId, locale, urlSlugs, hasBody, legacyIds));
}

/**
 * La parte dell'unione d'archivio che ha una pagina in `locale`.
 *
 * @param {Iterable<string>} union
 * @param {Readonly<Record<string, Partial<Record<string, string>>>>} urlSlugs
 * @param {string} locale
 * @param {(locale: string, articleId: string) => boolean} hasBody
 * @param {ReadonlySet<string> | null} [legacyIds] default: l'elenco del checkout
 * @returns {Set<string>}
 */
export function archiveSlugsForLocale(union, urlSlugs, locale, hasBody, legacyIds = defaultLegacyFallbackIds()) {
  const out = new Set();
  for (const id of union) {
    if (articleHasLocalePage(id, locale, urlSlugs, hasBody, legacyIds)) out.add(id);
  }
  return out;
}

/**
 * Numero di pagine d'archivio per lingua: `ceil(articoli con pagina / pageSize)`,
 * almeno 1 (una pagina vuota viene comunque emessa). Stessa formula e stessa
 * dimensione di pagina dell'emettitore (`renderArticleHubPagesCore`); l'ordine
 * degli articoli nelle pagine non entra nel conteggio.
 *
 * @param {{
 *   union: Iterable<string>,
 *   urlSlugs: Readonly<Record<string, Partial<Record<string, string>>>>,
 *   locales: readonly string[],
 *   pageSize: number,
 *   hasBody: (locale: string, articleId: string) => boolean,
 *   legacyIds?: ReadonlySet<string> | null,
 * }} args
 * @returns {Record<string, number>}
 */
export function archivePagesByLocale({ union, urlSlugs, locales, pageSize, hasBody, legacyIds = defaultLegacyFallbackIds() }) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new Error(`archivePagesByLocale: pageSize non valido (${pageSize})`);
  }
  const all = [...union];
  return Object.fromEntries(
    locales.map((locale) => {
      const total = archiveSlugsForLocale(all, urlSlugs, locale, hasBody, legacyIds).size;
      return [locale, Math.max(1, Math.ceil(total / pageSize))];
    }),
  );
}

/**
 * Le pagine d'archivio da elencare, lingua per lingua: page-1..page-N dove N e'
 * il conteggio di QUELLA lingua. `baseOf(locale)` da' il path di page-1.
 *
 * @param {Record<string, number>} pagesByLocale
 * @param {(locale: string) => string} baseOf
 * @returns {{ locale: string, page: number, loc: string }[]}
 */
export function archivePageLocs(pagesByLocale, baseOf) {
  const out = [];
  for (const [locale, pages] of Object.entries(pagesByLocale)) {
    const base = baseOf(locale);
    for (let page = 1; page <= pages; page++) {
      out.push({ locale, page, loc: page === 1 ? base : `${base.slice(0, -1)}/page-${page}/` });
    }
  }
  return out;
}

/** Ogni sezione nota al core, attiva o no (per controlli di collisione, mai per costruire). */
export const KNOWN_SECTION_IDS = Object.freeze(Object.keys(ARTICLE_SECTION_CORE_ALL));
