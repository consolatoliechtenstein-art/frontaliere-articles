/**
 * Recupero del testo di una fonte quando l'estrazione principale rende troppo
 * poco (soglia `MIN_USEFUL_SOURCE_CHARS`).
 *
 * Due difetti osservati nei rigetti di qualita' dei cantoni: una pagina il cui
 * `<main>` contiene solo il menu e un feed atom che l'estrattore HTML non sa leggere. In entrambi i casi il topic-gate
 * giudicava «fonte irrilevante» un testo che era soltanto estratto male, e
 * l'URL finiva nel tracker delle fonti rifiutate per 48 ore.
 *
 * Questo modulo prova le altre estrazioni disponibili (JSON-LD, meta + paragrafi
 * della pagina intera, campi del feed) e restituisce la migliore. Se anche la
 * migliore resta sotto soglia, il chiamante scarta la headline PRIMA della
 * bozza senza ricordare l'URL: un'estrazione riparata in seguito non resta
 * bloccata. Nessun gate viene abbassato.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { capExtractedText, extractArticleText } from './extract-article-text.mjs';
import { isTrackingParam } from './source-url-ledger.mjs';

export const MIN_USEFUL_SOURCE_CHARS = 400;

const MIN_PARAGRAPH_CHARS = 40;
// Solo i blocchi strutturali che l'estrattore principale non puo' togliere da
// un frammento gia' isolato; i filtri antirumore (cookie, banner, advertising,
// newsletter, `JUNK_PATTERNS`) NON sono duplicati qui: i paragrafi della radice
// passano dall'estrattore principale (`filteredParagraphs`).
const NOISE_SELECTOR = 'script:not([type="application/ld+json"]), style, iframe, nav, footer, aside, form, header, noscript';

function squash(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function quietDom(html, options = {}) {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', () => {});
  return new JSDOM(html, { virtualConsole, ...options });
}

function htmlToText(fragment) {
  try {
    const dom = quietDom(`<body>${fragment}</body>`);
    dom.window.document.querySelectorAll('script, style').forEach((node) => node.remove());
    return squash(dom.window.document.body.textContent);
  } catch {
    return squash(String(fragment).replace(/<[^>]+>/g, ' '));
  }
}

// ── Identita' della pagina ───────────────────────────────────────────────
// Ogni estrazione alternativa deve provare di parlare DELLA notizia richiesta:
// un feed porta molte voci, un JSON-LD puo' descrivere organizzazione e sito,
// una pagina intera porta menu e articoli correlati. Senza prova (o con piu'
// candidati) l'estrazione e' rifiutata: fonte inutilizzabile, headline scartata
// prima della bozza.
/**
 * URL confrontabile: schema, `www.`, frammento, parametri di tracciamento (la
 * stessa lista di `newsUrlKey`, `isTrackingParam`) e `/` finale ignorati.
 *
 * Fail-closed: due URL distinti non collassano. La porta non di default resta
 * nella chiave (`:8443` != `443`) e la query e' serializzata con nomi e valori
 * codificati (`?a=x%26b%3Dy` != `?a=x&b=y`), ordinata per nome e valore.
 * Non delega a `newsUrlKey`: quella ignora la porta, minuscolizza il percorso
 * e serializza la query senza escaping, scelte giuste per il dedup dei ledger
 * ma non per provare l'identita' di una notizia.
 */
export function normalizeSourceUrl(raw, base) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let url;
  try { url = new URL(raw.trim(), base || undefined); } catch { return ''; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const port = url.port ? `:${url.port}` : '';
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !isTrackingParam(key))
    .map(([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)])
    .sort(([ka, va], [kb, vb]) => (ka < kb ? -1 : ka > kb ? 1 : va < vb ? -1 : va > vb ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${host}${port}${pathname}${params ? `?${params}` : ''}`;
}

/** Titolo confrontabile: senza accenti, maiuscole e punteggiatura. */
export function normalizeSourceTitle(raw) {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Un redirect alla radice del sito o a un percorso genitore di quello richiesto
 * non e' l'identita' della notizia: renderebbe «verificata» la pagina sbagliata.
 */
function usableFinalUrl(finalNorm, requestedNorms) {
  if (!finalNorm) return false;
  const finalPath = finalNorm.split('?')[0];
  if (!finalPath.includes('/')) return false;
  return !requestedNorms.some((requested) => requested.startsWith(`${finalPath}/`));
}

export function referenceOf(opts = {}) {
  const requestedRaw = [].concat(opts.sourceUrl ?? opts.sourceUrls ?? []).filter((value) => typeof value === 'string' && value);
  const requested = requestedRaw.map((value) => normalizeSourceUrl(value)).filter(Boolean);
  const base = requestedRaw.find((value) => normalizeSourceUrl(value)) || undefined;
  const urls = new Set(requested);
  const finalNorm = typeof opts.finalUrl === 'string' ? normalizeSourceUrl(opts.finalUrl) : '';
  if (usableFinalUrl(finalNorm, requested)) urls.add(finalNorm);
  const title = normalizeSourceTitle(opts.headline);
  return { urls, title, base, known: urls.size > 0 || title.length > 0 };
}

/** URL dichiarati (normalizzabili) fra quelli grezzi dati. */
function declaredUrls(ref, rawValues) {
  return rawValues
    .filter((value) => typeof value === 'string')
    .map((value) => normalizeSourceUrl(value, ref.base))
    .filter(Boolean);
}

/**
 * Fra gli URL dichiarati, quelli http(s) ASSOLUTI che non portano alla notizia
 * richiesta. Un identificatore che non e' un URL assoluto («123», `#article`,
 * un percorso relativo) non e' un conflitto: «basta che uno coincida» non
 * deve far passare un nodo i cui altri URL indicano un'altra notizia.
 */
function conflictingUrls(ref, rawValues) {
  return rawValues.filter((value) => {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return false;
    const normalized = normalizeSourceUrl(value);
    return normalized !== '' && !ref.urls.has(normalized);
  });
}

function urlMatches(ref, raw) {
  const normalized = normalizeSourceUrl(raw, ref.base);
  return normalized !== '' && ref.urls.has(normalized);
}

function titleMatches(ref, raw) {
  const normalized = normalizeSourceTitle(raw);
  return ref.title !== '' && normalized === ref.title;
}

// ── JSON-LD ──────────────────────────────────────────────────────────────
const ARTICLE_TYPES = new Set([
  'Article', 'NewsArticle', 'ReportageNewsArticle', 'AnalysisNewsArticle', 'BackgroundNewsArticle',
  'OpinionNewsArticle', 'ReviewNewsArticle', 'SatireNewsArticle', 'AdvertiserContentArticle',
  'ScholarlyArticle', 'MedicalScholarlyArticle', 'TechArticle', 'APIReference', 'Report',
  'BlogPosting', 'LiveBlogPosting', 'SocialMediaPosting', 'DiscussionForumPosting',
]);

function isArticleNode(node) {
  const types = [].concat(node['@type'] ?? []).filter((type) => typeof type === 'string');
  return types.some((type) => ARTICLE_TYPES.has(type.split(/[/#:]/).pop()));
}

function nodeRefersToPage(node, ref) {
  const entity = node.mainEntityOfPage;
  const entityRefs = [
    typeof entity === 'string' ? entity : null,
    entity && typeof entity === 'object' ? entity['@id'] : null,
    entity && typeof entity === 'object' ? entity.url : null,
  ];
  // Un `@id` con frammento (`https://sito/#article`) nomina un'entita', non una
  // pagina: conta come identita' solo se combacia, non puo' far rifiutare.
  const idRaw = typeof node['@id'] === 'string' ? node['@id'] : null;
  const idDeclares = idRaw && !idRaw.includes('#');
  const declared = declaredUrls(ref, [node.url, idDeclares ? idRaw : null, ...entityRefs]);
  const matching = [node.url, idRaw, ...entityRefs].some((value) => typeof value === 'string' && urlMatches(ref, value));
  // Basta che uno coincida solo se nessun altro URL assoluto dichiarato punta altrove.
  if (conflictingUrls(ref, [node.url, idDeclares ? idRaw : null, ...entityRefs]).length > 0) return false;
  if (matching) return true;
  // Un URL dichiarato che non combacia vale piu' del titolo: rifiutato anche a titolo uguale.
  if (declared.length > 0) return false;
  return titleMatches(ref, node.headline);
}

function collectJsonLdNodes(value, out, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return;
  if (Array.isArray(value)) { for (const item of value) collectJsonLdNodes(item, out, depth + 1); return; }
  out.push(value);
  if (value['@graph']) collectJsonLdNodes(value['@graph'], out, depth + 1);
}

export function jsonLdText(document, ref) {
  if (!ref.known) return '';
  const texts = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    try { parsed = JSON.parse(script.textContent); } catch { continue; }
    const nodes = [];
    collectJsonLdNodes(parsed, nodes);
    for (const node of nodes) {
      if (!isArticleNode(node) || !nodeRefersToPage(node, ref)) continue;
      const parts = [node.headline, node.description, node.articleBody, node.text]
        .filter((part) => typeof part === 'string')
        .map(squash)
        .filter(Boolean);
      const joined = [...new Set(parts)].join('\n\n');
      if (joined) texts.push(joined);
    }
  }
  // Due articoli diversi che rispondono alla stessa pagina: ambiguo, rifiutato.
  // Lo stesso nodo ripetuto (stesso testo) non e' ambiguita'.
  return new Set(texts).size === 1 ? texts[0] : '';
}

// ── Meta + paragrafi ─────────────────────────────────────────────────────
const RELATED_SELECTOR = [
  '[class*="related"]', '[id*="related"]', '[class*="correl"]', '[id*="correl"]',
  '[class*="teaser"]', '[class*="recommend"]', '[class*="trending"]', '[class*="newsletter"]',
  '[class*="comment"]', '[id*="comment"]', '[class*="share"]', '[class*="widget"]',
  '[class*="sidebar"]', '[class*="ultime"]', '[class*="leggi-anche"]', '[class*="more-"]',
  'article', 'section[aria-label]',
].join(', ');

/**
 * 'match' | 'mismatch' | 'unknown'. Canonical/og:url dichiarati decidono; solo
 * se non ce n'e' conta il titolo (og:title, poi il primo h1).
 */
function pageIdentity(document, ref) {
  const attr = (selector, name) => document.querySelector(selector)?.getAttribute(name) || '';
  const declared = [attr('link[rel="canonical"]', 'href'), attr('meta[property="og:url"]', 'content')];
  if (conflictingUrls(ref, declared).length > 0) return 'mismatch';
  if (declared.some((value) => urlMatches(ref, value))) return 'match';
  if (declaredUrls(ref, declared).length > 0) return 'mismatch';
  const titles = [attr('meta[property="og:title"]', 'content'), document.querySelector('h1')?.textContent];
  return titles.some((value) => titleMatches(ref, value)) ? 'match' : 'unknown';
}

function headingMatches(article, ref) {
  return [...article.querySelectorAll('h1, h2, h3')].some((heading) => titleMatches(ref, heading.textContent)
    || [...heading.querySelectorAll('a[href]')].some((a) => urlMatches(ref, a.getAttribute('href'))));
}

/** La sola radice editoriale della pagina; null se assente o ambigua. */
function editorialRoot(document, ref) {
  const body = document.querySelectorAll('[itemprop="articleBody"]');
  if (body.length === 1) return body[0];
  if (body.length > 1) return null;
  const articles = [...document.querySelectorAll('article')].filter((node) => !node.parentElement?.closest('article'));
  if (articles.length === 1) return articles[0];
  if (articles.length > 1) {
    const matching = articles.filter((node) => headingMatches(node, ref));
    return matching.length === 1 ? matching[0] : null;
  }
  const mains = document.querySelectorAll('main');
  return mains.length === 1 ? mains[0] : null;
}

// Due paragrafi sentinella che portano `<main>` sopra la soglia dei 2 paragrafi
// dell'estrattore principale: senza, una radice con un solo paragrafo valido
// cadrebbe nel ripiego «naive», che non filtra nulla. Sono tolti dall'output.
const SENTINEL_A = 'sentinella-recupero-alfa 0f3a9c71 sentinella-recupero-alfa';
const SENTINEL_B = 'sentinella-recupero-beta 5b82d1e4 sentinella-recupero-beta';

/**
 * Paragrafi della radice editoriale dopo i filtri dell'estrattore principale
 * (blocchi cookie, banner, advertising, newsletter, correlati; paragrafi brevi e
 * `JUNK_PATTERNS`), senza copiarne le liste: la radice, gia' verificata come la
 * notizia richiesta, e' riserializzata (script tolti) dentro un `<main>` e
 * passata a `extractArticleText`. Se l'estrattore non produce paragrafi
 * (`naive-fallback`, `empty`, `jsonld`) il risultato e' vuoto: mai testo non filtrato.
 */
function filteredParagraphs(root) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('script, style, template').forEach((node) => node.remove());
  const html = `<html><body><main><p>${SENTINEL_A}</p>${copy.outerHTML}<p>${SENTINEL_B}</p></main></body></html>`;
  const out = extractArticleText(html, { maxChars: Number.POSITIVE_INFINITY });
  if (!['article-tag', 'main-tag'].includes(out.method)) return [];
  return String(out.text || '').split(/\n\n/).map(squash)
    .filter((text) => text !== SENTINEL_A && text !== SENTINEL_B && text.length >= MIN_PARAGRAPH_CHARS);
}

export function metaAndParagraphsText(document, ref) {
  if (!ref.known) return '';
  const identity = pageIdentity(document, ref);
  // La pagina dichiara un'altra URL: niente, anche a titolo uguale.
  if (identity === 'mismatch') return '';
  const meta = (selector) => squash(document.querySelector(selector)?.getAttribute('content'));
  const own = identity === 'match';
  const title = own ? (meta('meta[property="og:title"]') || meta('meta[name="title"]')) : '';
  const description = own ? (meta('meta[property="og:description"]') || meta('meta[name="description"]')) : '';
  document.querySelectorAll(NOISE_SELECTOR).forEach((node) => node.remove());
  const root = editorialRoot(document, ref);
  let paragraphs = [];
  // Anche con una radice unica servono la pagina o la radice verificate.
  if (root && (own || headingMatches(root, ref))) {
    // Teaser, articoli correlati, commenti e condivisioni dentro la radice non sono la notizia.
    root.querySelectorAll(RELATED_SELECTOR).forEach((node) => node.remove());
    paragraphs = filteredParagraphs(root).slice(0, 40);
  }
  return [...new Set([title, description, ...paragraphs].filter(Boolean))].join('\n\n');
}

// ── Feed ─────────────────────────────────────────────────────────────────
const NS = '(?:[\\w.-]+:)?';
const ATOM_NS = 'http://www.w3.org/2005/Atom';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

function unwrapCdata(text) {
  return String(text || '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/u, '$1').trim();
}

/**
 * Documento che E' un feed, riconosciuto dalla radice e dal namespace con
 * qualunque prefisso: Atom (`feed`, namespace Atom), RSS (`rss`) e RDF/RSS 1.0
 * (`RDF`, namespace RDF). BOM, istruzioni di elaborazione, commenti e DOCTYPE
 * davanti alla radice sono saltati; una pagina HTML/XHTML non e' un feed
 * neppure se cita `<rss` nel testo.
 */
function isFeedDocument(raw) {
  if (typeof raw !== 'string') return false;
  let rest = raw.replace(/^\uFEFF/, '');
  for (let guard = 0; guard < 50; guard += 1) {
    rest = rest.replace(/^\s+/, '');
    const skipped = rest
      .replace(/^<\?[\s\S]*?\?>/, '')
      .replace(/^<!--[\s\S]*?-->/, '')
      .replace(/^<!DOCTYPE\b(?:[^>[]|\[[\s\S]*?\])*>/i, '');
    if (skipped === rest) break;
    rest = skipped;
  }
  const root = /^<((?:([\w.-]+):)?([\w.-]+))\b([^>]*)>/.exec(rest);
  if (!root) return false;
  const [, , prefix, local, attrs] = root;
  const declares = (uri) => new RegExp(`\\bxmlns${prefix ? `:${prefix}` : ''}\\s*=\\s*["']${uri.replace(/[.?]/g, '\\$&')}["']`).test(attrs);
  if (local === 'feed') return declares(ATOM_NS);
  if (local === 'RDF') return declares(RDF_NS);
  return local === 'rss';
}

const RSS1_NS = 'http://purl.org/rss/1.0/';
const CONTENT_NS = 'http://purl.org/rss/1.0/modules/content/';

/**
 * Dichiarazioni `xmlns` / `xmlns:prefisso` di un tag (o dell'intero documento):
 * prefisso -> insieme degli URI dichiarati ('' e' lo spazio dei nomi predefinito).
 */
function collectNamespaces(text, into = new Map()) {
  for (const match of String(text || '').matchAll(/\bxmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const prefix = match[1] || '';
    const uri = (match[2] ?? match[3] ?? '').trim();
    if (!into.has(prefix)) into.set(prefix, new Set());
    into.get(prefix).add(uri);
  }
  return into;
}

/**
 * Un elemento `link`/`guid`/`id`/`entry`/`item` e' identita' della voce solo se
 * non ha prefisso (RSS 2.0) o se il prefisso e' dichiarato per Atom (o, per i
 * soli contenitori, per RSS 1.0). Un prefisso non dichiarato, ambiguo (piu' URI)
 * o di un'estensione (`foo:link`, `media:id`) non e' identita'.
 */
function namespaceResolver(raw, open) {
  const declared = collectNamespaces(raw);
  for (const [prefix, uris] of collectNamespaces(open)) declared.set(prefix, uris);
  return (prefix, allowed) => {
    if (!prefix) return true;
    const uris = declared.get(prefix);
    return Boolean(uris) && uris.size === 1 && allowed.includes([...uris][0]);
  };
}

function entryIdentity(open, entry, raw = '') {
  const urls = [];
  const inScope = namespaceResolver(raw, open);
  // Solo `rdf:about` (attributo nello spazio dei nomi RDF, qualunque prefisso
  // dichiarato): un `about` senza prefisso o di un'estensione non e' identita'.
  for (const match of open.matchAll(/\b([\w.-]+):about\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = match[2] ?? match[3];
    if (value && inScope(match[1], [RDF_NS])) urls.push(value.replace(/&amp;/g, '&'));
  }
  for (const match of entry.matchAll(new RegExp(`<(?:([\\w.-]+):)?link\\b([^>]*?)/?>`, 'gi'))) {
    if (!inScope(match[1], [ATOM_NS])) continue;
    const attrs = match[2];
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1];
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1];
    if (href && (!rel || rel === 'alternate')) urls.push(href.replace(/&amp;/g, '&'));
  }
  for (const match of entry.matchAll(new RegExp(`<((?:([\\w.-]+):)?(link|guid|id))\\b([^>]*)>([\\s\\S]*?)</\\1>`, 'gi'))) {
    if (!inScope(match[2], [ATOM_NS])) continue;
    const isLink = match[3].toLowerCase() === 'link';
    const value = unwrapCdata(match[5]).replace(/&amp;/g, '&');
    if (!value) continue;
    if (!isLink) {
      // `guid` e `id` sono identificatori, non indirizzi: un `guid isPermaLink="false"`
      // e' opaco, e un valore che non e' un URL assoluto («123») non si risolve
      // contro l'URL richiesto, o ogni voce con `guid` uguale all'ultimo segmento
      // passerebbe per la notizia richiesta. L'identita' si prova con i link effettivi.
      if (/\bisPermaLink\s*=\s*["']false["']/i.test(match[4])) continue;
      if (!/^https?:\/\//i.test(value)) continue;
    }
    urls.push(value);
  }
  const title = unwrapCdata(new RegExp(`<${NS}title\\b[^>]*>([\\s\\S]*?)</${NS}title>`, 'i').exec(entry)?.[1] || '');
  return { urls, title: htmlToText(title.includes('&lt;') ? title.replace(/&lt;/g, '<').replace(/&gt;/g, '>') : title) };
}

/** La sola voce del feed che corrisponde alla notizia; null se nessuna o piu' di una. */
function matchingFeedEntry(raw, ref) {
  if (!ref.known) return null;
  const entryRx = new RegExp(`<(${NS}(?:entry|item))\\b([^>]*)>([\\s\\S]*?)</\\1>`, 'gi');
  const identities = [...raw.matchAll(entryRx)]
    .filter((match) => namespaceResolver(raw, match[2])(/^([\w.-]+):/.exec(match[1])?.[1], [ATOM_NS, RSS1_NS]))
    .map((match) => ({ entry: { text: match[3], open: match[2] }, ...entryIdentity(match[2], match[3], raw) }));
  // Una voce con un URL assoluto diverso (link giusto, `id` di un'altra notizia) non e' la notizia.
  const byUrl = identities.filter((item) => item.urls.some((value) => urlMatches(ref, value))
    && conflictingUrls(ref, item.urls).length === 0);
  if (byUrl.length > 0) return byUrl.length === 1 ? byUrl[0].entry : null;
  // Il titolo vale solo per una voce che non dichiara alcun URL.
  const byTitle = identities.filter((item) => declaredUrls(ref, item.urls).length === 0 && titleMatches(ref, item.title));
  return byTitle.length === 1 ? byTitle[0].entry : null;
}

/**
 * Testo della SOLA voce di un feed atom/RSS/RDF che corrisponde alla notizia
 * (`opts.sourceUrl` su link/guid/id/rdf:about; il titolo identico solo per una
 * voce senza URL): content, summary, description. Nessuna o piu' voci: ''.
 */
export function extractFeedText(raw, opts = {}) {
  if (!isFeedDocument(raw)) return '';
  const found = matchingFeedEntry(raw, referenceOf(opts));
  if (!found) return '';
  const inScope = namespaceResolver(raw, found.open);
  const parts = [];
  // Solo i campi senza prefisso (RSS 2.0), del namespace Atom dichiarato e
  // `content:encoded` con il namespace content dichiarato: `media:description`
  // e ogni altra estensione non sono il testo della fonte.
  const fieldRx = new RegExp(`<((?:([\\w.-]+):)?(content|summary|description|encoded))(?![\\w:.-])[^>]*>([\\s\\S]*?)</\\1>`, 'gi');
  for (const match of found.text.matchAll(fieldRx)) {
    const prefix = match[2];
    const local = match[3].toLowerCase();
    if (local === 'encoded' ? !prefix || !inScope(prefix, [CONTENT_NS]) : !inScope(prefix, [ATOM_NS])) continue;
    const inner = unwrapCdata(match[4]);
    // Un campo non-CDATA porta markup escapato: lo si decodifica una volta.
    let markup = inner;
    if (inner.includes('&lt;')) {
      try { markup = quietDom(`<body>${inner}</body>`).window.document.body.textContent; } catch { /* resta com'e' */ }
    }
    const decoded = htmlToText(markup);
    if (decoded.length >= MIN_PARAGRAPH_CHARS) parts.push(decoded);
  }
  return [...new Set(parts)].join('\n\n');
}

/**
 * @param {string} html pagina o feed scaricato
 * @param {object} [opts] opzioni di `extractArticleText` piu' `sourceUrl` (stringa o
 *   elenco) e `headline`: l'identita' della notizia. Senza, il recupero e' rifiutato.
 * @returns {{text: string, method: string, paragraphCount: number, publishedAt?: string,
 *            recovered: boolean, usable: boolean, primaryChars: number}}
 */
export function extractArticleTextRecovering(html, opts = {}) {
  const maxChars = Number(opts.maxChars || 8000);
  // Un feed atom/RSS non e' una pagina: l'estrattore HTML ne legge markup o
  // l'insieme di TUTTE le voci. La fonte e' la sola voce della notizia; se non
  // c'e' (o e' ambigua) il feed e' rifiutato e non si ripiega sul testo intero.
  const ref = referenceOf(opts);
  if (isFeedDocument(html)) {
    const text = capExtractedText(extractFeedText(html, opts), maxChars);
    return {
      text,
      method: text ? 'recovered:feed-fields' : 'feed-rejected',
      paragraphCount: text ? text.split(/\n\n/).length : 0,
      recovered: text.length > 0,
      usable: text.length >= MIN_USEFUL_SOURCE_CHARS,
      primaryChars: 0,
    };
  }
  const primary = extractArticleText(html, opts);
  const primaryChars = String(primary.text || '').length;
  if (primaryChars >= MIN_USEFUL_SOURCE_CHARS) {
    return { ...primary, recovered: false, usable: true, primaryChars };
  }

  const candidates = [];
  if (typeof html === 'string' && html) {
    try {
      const jsonLd = jsonLdText(quietDom(html).window.document, ref);
      if (jsonLd) candidates.push({ method: 'jsonld-description', text: jsonLd });
    } catch { /* estrazione alternativa non disponibile */ }
    try {
      const metaText = metaAndParagraphsText(quietDom(html).window.document, ref);
      if (metaText) candidates.push({ method: 'meta-and-paragraphs', text: metaText });
    } catch { /* idem */ }
  }

  let best = null;
  for (const candidate of candidates) {
    const text = capExtractedText(candidate.text, maxChars);
    if (!best || text.length > best.text.length) best = { ...candidate, text };
  }
  if (best && best.text.length > primaryChars) {
    return {
      text: best.text,
      method: `recovered:${best.method}`,
      paragraphCount: best.text.split(/\n\n/).length,
      publishedAt: primary.publishedAt,
      recovered: true,
      usable: best.text.length >= MIN_USEFUL_SOURCE_CHARS,
      primaryChars,
    };
  }
  return { ...primary, recovered: false, usable: false, primaryChars };
}

export { isFeedDocument };

export default { MIN_USEFUL_SOURCE_CHARS, normalizeSourceUrl, normalizeSourceTitle, extractFeedText, extractArticleTextRecovering };
