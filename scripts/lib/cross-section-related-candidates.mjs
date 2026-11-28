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
 * Fail-open per costruzione: se l'API non risponde o i documenti non sono dello
 * stesso commit, nessun candidato e un avviso. L'effetto e' l'assenza dei link
 * cross-sezione, mai un link verso una pagina non verificata.
 */
import { publishedArticleLocales, SECTION_PATHS } from './build-sitemap.mjs';

export const CROSS_SECTION_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);
const SITE_ORIGIN = 'https://frontaliereticino.ch';
const FETCH_TIMEOUT_MS = 20_000;

/** `<loc>` -> path del sito, senza query ne' frammento. */
export function sitemapLocPaths(xml) {
  const paths = new Set();
  for (const match of String(xml ?? '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    try {
      const url = new URL(match[1].replace(/&amp;/g, '&'));
      if (url.origin === SITE_ORIGIN) paths.add(url.pathname);
    } catch { /* loc malformata: non e' un path indicizzabile */ }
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
 *   metaByLocale: Record<string, Record<string,string>>, indexablePaths: Set<string> }} section
 */
export function buildSectionCandidates(section) {
  const paths = section.paths ?? SECTION_PATHS[section.name];
  const candidates = [];
  for (const article of section.registry) {
    const published = publishedArticleLocales(article, paths, section.slugMap, new Set(), section.fallbackReasons);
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

async function fetchJson(fetchImpl, url, accept = 'json') {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': 'frontaliere-articles-render/1.0 (cross-section related)' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return accept === 'text' ? response.text() : response.json();
}

/**
 * Legge l'API pubblicata e restituisce i candidati di tutte le sezioni TRANNE
 * quella in resa. Lancia se i documenti non sono dello stesso commit: usare un
 * insieme misto produrrebbe link verso pagine non ancora (o non piu') vere.
 *
 * @param {object} opts
 * @param {string} opts.apiBase base dell'API pubblicata (senza slash finale)
 * @param {string} opts.currentSection sezione in resa, esclusa
 * @param {Array<{section: string, api: object}>} opts.sections `PUBLISHED_API_SECTIONS`
 * @param {typeof fetch} [opts.fetchImpl]
 */
export async function loadPublishedCrossSectionCandidates({ apiBase, currentSection, sections, fetchImpl = fetch }) {
  const base = String(apiBase).replace(/\/+$/, '');
  const manifest = await fetchJson(fetchImpl, `${base}/manifest.json`);
  if (!manifest?.commit) throw new Error('manifest.json senza commit');
  const slugsDoc = await fetchJson(fetchImpl, `${base}/slugs.json`);
  if (slugsDoc.commit !== manifest.commit) throw new Error('slugs.json non corrisponde al commit del manifest');

  const candidates = [];
  const cache = new Map();
  const once = (key, load) => {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key);
  };
  for (const { section: name, api } of sections) {
    if (name === currentSection) continue;
    const registry = await once(api.registry, () => fetchJson(fetchImpl, `${base}/${api.registry}`));
    if (!Array.isArray(registry)) throw new Error(`${api.registry} non e' un array`);
    const rows = registry
      .filter((row) => row?.commit === manifest.commit && (api.family === null || row.section === name))
      .map((row) => ({ id: row.id, date: row.date }));
    const slugMap = api.family === null ? slugsDoc[api.slugsKey] : slugsDoc[api.slugsKey]?.[name];
    if (!slugMap || typeof slugMap !== 'object') throw new Error(`slugs.json senza mappa ${api.slugsKey} per ${name}`);
    const fallbackReasons = (api.family === null ? slugsDoc.fallbackReasons?.[api.slugsKey] : slugsDoc.fallbackReasons?.[api.slugsKey]?.[name]) ?? {};
    const metaByLocale = {};
    for (const locale of CROSS_SECTION_LOCALES) {
      metaByLocale[locale] = await once(api.metaFile(locale), () => fetchJson(fetchImpl, `${base}/${api.metaFile(locale)}`));
    }
    const indexablePaths = sitemapLocPaths(await fetchJson(fetchImpl, `${base}/${api.sitemap}`, 'text'));
    candidates.push(...buildSectionCandidates({ name, registry: rows, slugMap, fallbackReasons, metaByLocale, indexablePaths }));
  }
  return candidates;
}

/**
 * Per la pipeline di render: un solo caricamento per processo, fail-open con
 * avviso. `CROSS_SECTION_RELATED=0` lo spegne (nessun candidato, render invariato).
 */
let memo = null;
export async function crossSectionCandidatesForRender({ currentSection, sections, apiBase, env = process.env, logger = console, fetchImpl }) {
  if (env.CROSS_SECTION_RELATED === '0') return [];
  const key = `${currentSection}|${apiBase}`;
  if (memo?.key === key) return memo.value;
  let value = [];
  try {
    value = await loadPublishedCrossSectionCandidates({ apiBase, currentSection, sections, fetchImpl });
  } catch (error) {
    logger.warn(`[cross-section-related] nessun candidato, correlati solo della sezione: ${error.message}`);
  }
  memo = { key, value };
  return value;
}

/** Solo per i test. */
export function resetCrossSectionCandidatesMemo() {
  memo = null;
}
