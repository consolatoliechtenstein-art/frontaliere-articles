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
 * codificati (`?a=x%26b%3Dy` != `?a=x&b=y`), ordinata per nome ma non per
 * valore: l'ordine dei parametri ripetuti di una stessa chiave e' conservato.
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
    // Solo fra chiavi distinte: i valori di una stessa chiave restano nell'ordine
    // dell'URL (`id=1&id=2` != `id=2&id=1`); `sort` e' stabile.
    .sort(([ka], [kb]) => (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${host}${port}${pathname}${params ? `?${params}` : ''}`;
}

/**
 * UNICA lettura dell'identita' PER PERCORSO di un URL normalizzato
 * (`normalizeSourceUrl`): host e percorso, mai query ne' frammento. Ogni
 * confronto di identita' del modulo passa da qui: la chiave del percorso, i
 * segmenti, lo slug e gli id numerici (5 cifre o piu', che non sono un anno)
 * del percorso. Una cifra nell'host, nella query o nel frammento non e' mai un
 * identificativo di notizia: `/news/12345` che diventa `/search?q=12345` non
 * conserva niente. La query puo' solo SMENTIRE (due URL con lo stesso percorso e
 * query diverse restano distinti in `normalizeSourceUrl`), mai provare.
 *
 * @returns {{pathKey: string, hasPath: boolean, segments: string[], slug: string, ids: string[]}}
 */
const COMPACT_DATE_RE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
export function sourceUrlPathIdentity(normalized) {
  const key = typeof normalized === 'string' ? normalized : '';
  const pathKey = key.split('?')[0];
  const slash = pathKey.indexOf('/');
  const segments = slash === -1 ? [] : pathKey.slice(slash + 1).split('/').filter(Boolean)
    .map((segment) => segment.replace(/\.[a-z0-9]{2,5}$/i, ''));
  const last = segments[segments.length - 1] || '';
  const slug = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+$/u.test(last) && last.length >= 10 ? last : '';
  // Una data compatta (`20261206`, anno 19xx/20xx + mese + giorno validi) e' di TUTTE le notizie del giorno: non e' un id.
  const ids = [...new Set(segments.flatMap((segment) => (segment.match(/\d{5,}/g) || []).filter((run) => !COMPACT_DATE_RE.test(run))))];
  return { pathKey, hasPath: slash !== -1, segments, slug, ids };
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
  const { pathKey, hasPath } = sourceUrlPathIdentity(finalNorm);
  if (!finalNorm || !hasPath) return false;
  return !requestedNorms.some((requested) => sourceUrlPathIdentity(requested).pathKey.startsWith(`${pathKey}/`));
}

/**
 * L'URL finale conserva lo slug o un id numerico del PERCORSO richiesto? Slug e
 * id vengono da `sourceUrlPathIdentity` su entrambi i lati: la query e il
 * frammento non contano mai (un redirect verso una ricerca con l'id in query non
 * prova niente), il tracking in query non toglie la prova.
 */
function finalKeepsNewsIdentifier(finalNorm, requestedNorms) {
  const final = sourceUrlPathIdentity(finalNorm);
  const finalSegments = new Set(final.segments);
  const finalRuns = new Set(final.ids);
  return requestedNorms.some((requested) => {
    // Un parametro di query (non di tracking: `normalizeSourceUrl` li ha gia' tolti) presente da entrambi i lati con un
    // valore diverso e' un'altra notizia: `/slug?id=7` -> `/slug?id=8` non prova niente, nemmeno col percorso uguale.
    if (queryConflicts(requested, finalNorm)) return false;
    const wanted = sourceUrlPathIdentity(requested);
    return (wanted.slug !== '' && finalSegments.has(wanted.slug)) || wanted.ids.some((id) => finalRuns.has(id));
  });
}

/** `true` se i due URL normalizzati dichiarano lo stesso parametro di query con valori diversi. */
function queryConflicts(a, b) {
  let qa;
  let qb;
  // Gli URL normalizzati non hanno schema (`host/percorso?query`): la query si legge a mano.
  const queryOf = (url) => new URLSearchParams(String(url).split('#')[0].split('?').slice(1).join('?'));
  try { qa = queryOf(a); qb = queryOf(b); } catch { return false; }
  for (const key of new Set([...qa.keys()])) {
    if (!qb.has(key)) continue;
    // L'ordine dei valori ripetuti e' parte dell'identita' (`normalizeSourceUrl` lo conserva): `id=1&id=2` != `id=2&id=1`.
    const left = qa.getAll(key).join('\u0000');
    const right = qb.getAll(key).join('\u0000');
    if (left !== right) return true;
  }
  return false;
}

export function referenceOf(opts = {}) {
  const requestedRaw = [].concat(opts.sourceUrl ?? opts.sourceUrls ?? []).filter((value) => typeof value === 'string' && value);
  const requested = requestedRaw.map((value) => normalizeSourceUrl(value)).filter(Boolean);
  const urls = new Set(requested);
  const finalNorm = typeof opts.finalUrl === 'string' ? normalizeSourceUrl(opts.finalUrl) : '';
  // Gli URL relativi dichiarati dalla pagina si risolvono contro l'indirizzo che la
  // pagina ha davvero (quello finale dopo i redirect), non contro quello richiesto.
  const base = (finalNorm ? opts.finalUrl.trim() : '') || requestedRaw.find((value) => normalizeSourceUrl(value)) || undefined;
  // `redirected`: l'indirizzo scaricato non e' quello richiesto (un `finalUrl`
  // vuoto o assente = nessun redirect noto; http->https, `www`, slash finale e
  // parametri di tracking si normalizzano nello stesso URL e NON sono redirect).
  // `finalRejected`: il redirect porta alla radice del sito o a un percorso
  // genitore, quindi la pagina scaricata non e' la notizia richiesta.
  const redirected = finalNorm !== '' && !requested.includes(finalNorm);
  const finalRejected = redirected && !usableFinalUrl(finalNorm, requested);
  // Il target di un redirect non si autocertifica: ne' il suo URL ne' il suo
  // canonical provano che sia la notizia richiesta. L'URL finale entra fra quelli
  // attesi solo con una prova indipendente: lo slug o l'id numerico del percorso
  // richiesto compaiono nell'URL finale (`finalProven`), oppure, in
  // `verifySourceIdentity`, il titolo dichiarato coincide con la headline.
  const finalProven = redirected && !finalRejected && finalKeepsNewsIdentifier(finalNorm, requested);
  if (finalProven) urls.add(finalNorm);
  const title = normalizeSourceTitle(opts.headline);
  return {
    urls, requested: new Set(requested), title, base, redirected, finalRejected, finalProven,
    finalNorm: redirected && !finalRejected ? finalNorm : '',
    known: urls.size > 0 || title.length > 0,
  };
}

/**
 * UNICA decisione sull'identita': il testo preso da questo nodo/pagina/voce
 * appartiene alla notizia richiesta? Ogni percorso la applica sul nodo o sulla
 * pagina da cui prende davvero il testo (pagina principale e ripiego, JSON-LD
 * nodo singolo e `@graph`, feed RSS/Atom/RDF, redirect), senza regole proprie.
 *
 * `declared`: `urls` (canonical, og:url, `url`, `mainEntityOfPage`, link e guid
 * della voce), `ids` (`@id` JSON-LD: nomina un'entita', quindi con frammento puo'
 * provare ma non smentire), `titles` (og:title, h1, headline del nodo).
 *
 * 1. Ogni URL dichiarato e' risolto in assoluto contro l'URL finale della pagina
 *    (`ref.base`) e normalizzato: un URL relativo conta come uno assoluto.
 * 2. Basta UN URL dichiarato che non porta alla notizia richiesta (o al suo
 *    redirect lecito) per rifiutare, anche se un altro coincide.
 * 3. Prova positiva: almeno un URL coincide; se nessun URL e' dichiarato vale il
 *    titolo uguale a quello richiesto, anche dopo un redirect.
 * 4. Dopo un redirect l'URL finale non si autocertifica: e' atteso solo se il
 *    titolo dichiarato coincide con la headline o se conserva lo slug/id
 *    numerico del percorso richiesto (`ref.finalProven`).
 *
 * @returns {{verdict: 'match'|'mismatch'|'unknown', by: 'url'|'title'|null}}
 */
export function verifySourceIdentity(declared, ref) {
  const result = (verdict, by = null) => ({ verdict, by });
  if (!ref?.known) return result('unknown');
  const resolve = (raw) => (typeof raw === 'string' ? normalizeSourceUrl(raw, ref.base) : '');
  const urls = (declared?.urls || []).map(resolve).filter(Boolean);
  // `@id` con frammento: l'URL senza frammento e' la pagina base. Se la base e' la
  // radice del sito (`https://sito/#organization`) e' un identificatore di entita':
  // puo' coincidere, non puo' smentire. Se la base ha un percorso e' una pagina e vale
  // come ogni altro URL: una pagina base che e' un'altra notizia smentisce, anche col
  // frammento (`https://sito/altra-notizia-12345#article`).
  const ids = [];
  for (const raw of declared?.ids || []) {
    const normalized = resolve(raw);
    if (!normalized) continue;
    const entityOnly = typeof raw === 'string' && raw.includes('#')
      && sourceUrlPathIdentity(normalized).segments.length === 0;
    if (entityOnly) ids.push(normalized);
    else urls.push(normalized);
  }
  const titles = (declared?.titles || []).filter((value) => typeof value === 'string');
  const titleProves = ref.title !== '' && titles.some((value) => normalizeSourceTitle(value) === ref.title);
  // Dopo un redirect l'URL finale e' atteso solo con la prova indipendente del
  // titolo (quella dello slug/id e' gia' in `ref.urls`): da solo non prova nulla.
  const expected = (value) => ref.urls.has(value) || (titleProves && ref.finalNorm !== '' && value === ref.finalNorm);
  if (urls.some((value) => !expected(value))) return result('mismatch');
  if ([...urls, ...ids].some((value) => ref.urls.has(value))) return result('match', 'url');
  if (titleProves) return result('match', 'title');
  return result('unknown');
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

/**
 * Dichiarazioni di URL di un nodo JSON-LD: `url`, `mainEntityOfPage` (stringa,
 * oggetto con `@id` o `url`) e `@id`. UNICA lettura, usata sia per l'identita'
 * del nodo sia per quella della pagina.
 */
function jsonLdNodeDeclarations(node) {
  return {
    urls: [...declaredUrlValues(node.url), ...declaredUrlValues(node.mainEntityOfPage)],
    ids: declaredUrlValues(node['@id'], { objects: false }),
  };
}

/**
 * Ogni valore di URL di JSON-LD puo' essere una stringa, un ARRAY di stringhe o di oggetti, o un oggetto con `@id`/`url`
 * (`url: [a, b]`, `mainEntityOfPage: [{ '@id': a }, b]`): tutti si appiattiscono nella stessa lista e ognuno si verifica,
 * cosi' un URL discordante in un array non e' scartato in silenzio e non basta il titolo a promuovere il nodo.
 */
function declaredUrlValues(value, { objects = true, depth = 0 } = {}) {
  if (depth > 4 || value === null || value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => declaredUrlValues(item, { objects, depth: depth + 1 }));
  if (objects && typeof value === 'object') {
    return [...declaredUrlValues(value['@id'], { objects: false, depth: depth + 1 }), ...declaredUrlValues(value.url, { objects: false, depth: depth + 1 })];
  }
  return [];
}

/** Identita' del NODO JSON-LD, con i suoi URL e la sua headline. */
function nodeIdentity(node, ref) {
  return verifySourceIdentity({ ...jsonLdNodeDeclarations(node), titles: [node.headline] }, ref);
}

function collectJsonLdNodes(value, out, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return;
  if (Array.isArray(value)) { for (const item of value) collectJsonLdNodes(item, out, depth + 1); return; }
  out.push(value);
  if (value['@graph']) collectJsonLdNodes(value['@graph'], out, depth + 1);
}

/** Tutti i nodi articolo dei JSON-LD della pagina (anche dentro `@graph`), senza verifica. */
function articleJsonLdNodes(document) {
  const articles = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    try { parsed = JSON.parse(script.textContent); } catch { continue; }
    const nodes = [];
    collectJsonLdNodes(parsed, nodes);
    articles.push(...nodes.filter(isArticleNode));
  }
  return articles;
}

/**
 * Nodi articolo del JSON-LD della pagina che passano `verifySourceIdentity` sul
 * NODO (mai su un nodo vicino dello stesso `@graph`). Nessun nodo vale su una
 * pagina il cui canonical/og:url punta a un'altra notizia, nemmeno con l'URL richiesto.
 */
function verifiedJsonLdNodes(document, ref) {
  if (!ref.known) return [];
  const pageRefutes = pageIdentity(document, ref) === 'mismatch';
  // Il canonical / og:url della pagina (senza i nodi JSON-LD, che sono quelli da giudicare) di un'altra notizia: vale per
  // OGNI nodo, anche con l'URL richiesto. Un nodo dichiarato giusto su una pagina che dichiara un altro articolo non e' la fonte.
  const pageLinksRefute = verifySourceIdentity({ ...pageDeclarations(document, { jsonLd: false }), titles: [] }, ref).verdict === 'mismatch';
  const valid = [];
  for (const node of articleJsonLdNodes(document)) {
    const identity = nodeIdentity(node, ref);
    if (identity.verdict !== 'match' || pageLinksRefute || (identity.by === 'title' && pageRefutes)) continue;
    valid.push(node);
  }
  return valid;
}

/** Testo del nodo verificato piu' lungo (headline, descrizione, corpo); i nodi che non passano sono esclusi. */
export function jsonLdText(document, ref) {
  let best = '';
  for (const node of verifiedJsonLdNodes(document, ref)) {
    const parts = [node.headline, node.description, node.articleBody, node.text]
      .filter((part) => typeof part === 'string')
      .map(squash)
      .filter(Boolean);
    const joined = [...new Set(parts)].join('\n\n');
    if (joined.length > best.length) best = joined;
  }
  return best;
}

/**
 * Il corpo (`articleBody`/`text`, oltre 200 caratteri come nell'estrattore
 * principale) del nodo verificato piu' lungo, con la sua data di pubblicazione.
 * Sostituisce il JSON-LD dell'estrattore principale, che prende il corpo piu'
 * lungo di qualunque nodo `@graph` senza controllarne tipo o URL.
 */
function verifiedJsonLdBody(document, ref) {
  let best = null;
  for (const node of verifiedJsonLdNodes(document, ref)) {
    const body = squash(typeof node.articleBody === 'string' && node.articleBody ? node.articleBody : node.text);
    if (body.length > 200 && (!best || body.length > best.text.length)) {
      const published = typeof node.datePublished === 'string' && !Number.isNaN(new Date(node.datePublished).getTime())
        ? new Date(node.datePublished).toISOString() : '';
      best = { text: body, publishedAt: published };
    }
  }
  return best;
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
 * Tutte le dichiarazioni di URL della pagina: OGNI `link rel=canonical` (anche
 * con altri token in `rel`), OGNI `og:url` (`property` o `name`) e `url` /
 * `mainEntityOfPage` / `@id` di OGNI nodo articolo JSON-LD (con `jsonLd: false`
 * solo canonical e og:url: la dichiarazione della PAGINA, senza i nodi). Un'unica
 * lista, confrontata con un'unica regola.
 */
function pageDeclarations(document, { jsonLd = true } = {}) {
  const urls = [];
  const ids = [];
  for (const link of document.querySelectorAll('link[rel][href]')) {
    const tokens = String(link.getAttribute('rel')).toLowerCase().split(/\s+/);
    if (tokens.includes('canonical')) urls.push(link.getAttribute('href'));
  }
  for (const meta of document.querySelectorAll('meta[content]')) {
    const name = String(meta.getAttribute('property') || meta.getAttribute('name') || '').trim().toLowerCase();
    if (name === 'og:url') urls.push(meta.getAttribute('content'));
  }
  if (jsonLd) {
    for (const node of articleJsonLdNodes(document)) {
      const declared = jsonLdNodeDeclarations(node);
      urls.push(...declared.urls);
      ids.push(...declared.ids);
    }
  }
  return { urls, ids };
}

/**
 * 'match' | 'mismatch' | 'unknown' secondo `verifySourceIdentity` sulla PAGINA:
 * l'identita' dichiarata e' l'INSIEME di tutte le dichiarazioni
 * (`pageDeclarations`) e la pagina e' accettata solo se OGNUNA corrisponde al
 * target; con og:title e il primo h1 per il titolo. Una pagina che non dichiara
 * nulla segue la regola di sempre (titolo, altrimenti `unknown`).
 */
function pageIdentity(document, ref) {
  const declared = pageDeclarations(document);
  return verifySourceIdentity({
    ...declared,
    titles: [document.querySelector('meta[property="og:title"]')?.getAttribute('content'), document.querySelector('h1')?.textContent],
  }, ref).verdict;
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
const ATOM_NS = 'http://www.w3.org/2005/Atom';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

function unwrapCdata(text) {
  return String(text || '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/u, '$1').trim();
}

/**
 * UNICA lettura del tag radice di un documento XML: salta BOM, spazi, istruzioni
 * di elaborazione, commenti e DOCTYPE (anche con sottoinsieme interno), poi legge
 * nome e attributi del primo elemento tenendo conto delle virgolette (`"` e `'`):
 * un `>` dentro un valore di attributo non chiude il tag. Ritorna
 * `{ name, prefix, local, attrs }` (`attrs`: Map nome -> valore, solo coppie con
 * valore tra virgolette) oppure `null` se il documento non inizia con un elemento
 * ben formato fino al `>` finale.
 */
export function readXmlRootTag(text) {
  if (typeof text !== 'string') return null;
  let rest = text.replace(/^\uFEFF/, '');
  for (let guard = 0; guard < 50; guard += 1) {
    rest = rest.replace(/^\s+/, '');
    const skipped = rest
      .replace(/^<\?[\s\S]*?\?>/, '')
      .replace(/^<!--[\s\S]*?-->/, '')
      .replace(/^<!DOCTYPE\b(?:"[^"]*"|'[^']*'|[^>["']|\[[\s\S]*?\])*>/i, '');
    if (skipped === rest) break;
    rest = skipped;
  }
  const open = /^<([\w.-]+(?::[\w.-]+)?)(?![\w.:-])((?:"[^"]*"|'[^']*'|[^>"'])*?)\/?>/.exec(rest);
  if (!open) return null;
  const [, name, attrText] = open;
  const attrs = new Map();
  for (const attr of attrText.matchAll(XML_ATTR_RX)) attrs.set(attr[1], attr[2] ?? attr[3]);
  const { prefix, local } = splitQName(name);
  return { name, prefix, local, attrs };
}

/**
 * Documento che E' un feed, riconosciuto dalla radice e dal namespace con
 * qualunque prefisso: Atom (`feed`, namespace Atom), RSS (`rss`) e RDF/RSS 1.0
 * (`RDF`, namespace RDF). Il tag radice si legge con `readXmlRootTag`; una
 * pagina HTML/XHTML non e' un feed neppure se cita `<rss` nel testo.
 */
function isFeedDocument(raw) {
  const root = readXmlRootTag(raw);
  if (!root) return false;
  const { prefix, local, attrs } = root;
  const declares = (uri) => attrs.get(prefix ? `xmlns:${prefix}` : 'xmlns')?.trim() === uri;
  if (local === 'feed') return declares(ATOM_NS);
  if (local === 'RDF') return declares(RDF_NS);
  return local === 'rss';
}

const RSS1_NS = 'http://purl.org/rss/1.0/';
const CONTENT_NS = 'http://purl.org/rss/1.0/modules/content/';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const MAX_XML_ELEMENTS = 20000;
const MAX_XML_DEPTH = 64;

// Un token XML: commento, CDATA, istruzione, DOCTYPE, tag di chiusura (1) o di
// apertura (2 nome, 3 attributi, 4 chiusura propria). Gli attributi tra apici
// possono contenere `>`.
const XML_TOKEN_RX = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE\b(?:[^>[]|\[[\s\S]*?\])*>|<\/([\w.:-]+)\s*>|<([\w.:-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gi;
const XML_ATTR_RX = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function splitQName(qname) {
  const parts = String(qname).split(':');
  if (parts.length === 1) return { prefix: '', local: parts[0] };
  if (parts.length === 2 && parts[0] && parts[1]) return { prefix: parts[0], local: parts[1] };
  return { prefix: null, local: qname };
}

/**
 * Albero minimo di un documento XML con i namespace risolti NELLO SCOPE
 * EFFETTIVO: ogni elemento eredita le dichiarazioni `xmlns` / `xmlns:p` degli
 * antenati e puo' ridefinirle. `ns` e' l'URI dell'elemento: '' se non ha
 * prefisso e nessun namespace predefinito e' in scope (RSS 2.0), `null` se il
 * prefisso non e' dichiarato (fail-closed: non coincide con nessun URI).
 * Un tag di chiusura che non coincide chiude l'antenato omonimo (HTML non
 * chiuso dentro `<description>`), uno senza antenato e' ignorato. Ritorna
 * `null` se non c'e' un'unica radice.
 */
function parseXml(raw) {
  const text = String(raw || '').replace(/^﻿/, '');
  const document = { children: [], scope: new Map([['xml', XML_NS]]), qname: null, base: '' };
  const stack = [document];
  let count = 0;
  for (const match of text.matchAll(XML_TOKEN_RX)) {
    if (match[1] !== undefined) {
      let index = stack.length - 1;
      while (index > 0 && stack[index].qname !== match[1]) index -= 1;
      if (index === 0) continue;
      while (stack.length > index) {
        const closed = stack.pop();
        closed.inner = text.slice(closed.innerStart, match.index);
      }
      continue;
    }
    if (match[2] === undefined) continue;
    count += 1;
    if (count > MAX_XML_ELEMENTS || stack.length > MAX_XML_DEPTH) return null;
    const parent = stack[stack.length - 1];
    const attrs = new Map();
    for (const attr of match[3].matchAll(XML_ATTR_RX)) attrs.set(attr[1], attr[2] ?? attr[3]);
    const scope = new Map(parent.scope);
    for (const [name, value] of attrs) {
      if (name === 'xmlns') scope.set('', value.trim());
      else if (name.startsWith('xmlns:')) scope.set(name.slice(6), value.trim());
    }
    const base = effectiveBase(parent.base, attrs.get('xml:base'));
    const { prefix, local } = splitQName(match[2]);
    const ns = prefix === null ? null : prefix ? (scope.get(prefix) ?? null) : (scope.get('') ?? '');
    const element = { qname: match[2], local, ns, attrs, scope, children: [], base, innerStart: match.index + match[0].length, inner: '' };
    parent.children.push(element);
    if (!match[4]) stack.push(element);
  }
  // Elementi rimasti aperti a fine documento: chiusi li'.
  while (stack.length > 1) { const open = stack.pop(); open.inner = text.slice(open.innerStart); }
  return document.children.length === 1 ? document.children[0] : null;
}

/**
 * `xml:base` effettivo di un elemento (XML Base): il valore dichiarato si
 * risolve contro quello ereditato dall'antenato; senza dichiarazione si
 * eredita. '' = nessuna base. Una base che non diventa assoluta (relativa senza
 * antenato assoluto, o non valida) resta non assoluta: `resolveXmlLink` la
 * tratta come non risolvibile (fail-closed), mai come assenza di base.
 */
function effectiveBase(inherited, declared) {
  if (declared === undefined) return inherited;
  const value = declared.replace(/&amp;/g, '&').trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    try { return new URL(value).href; } catch { return value; }
  }
  if (inherited && /^[a-z][a-z0-9+.-]*:/i.test(inherited)) {
    try { return new URL(value, inherited).href; } catch { return value; }
  }
  // Dichiarata (anche vuota) senza antenato assoluto: XML Base la risolve contro
  // l'antenato, quindi resta non assoluta. '.' e' il marcatore non assoluto: mai ''
  // (= nessuna base), che lascerebbe il link grezzo al confronto con `ref.base`.
  return value || inherited || '.';
}

/** Link assoluto secondo `xml:base`; null se la base e' dichiarata ma non assoluta/valida. */
function resolveXmlLink(raw, base) {
  if (!base) return raw;
  try { return new URL(raw, base).href; } catch { return null; }
}

/** Valore di un attributo con prefisso nel namespace dato (`rdf:about`), mai il solo nome locale. */
function namespacedAttr(element, ns, local) {
  for (const [name, value] of element.attrs) {
    const { prefix, local: attrLocal } = splitQName(name);
    if (prefix && attrLocal === local && element.scope.get(prefix) === ns) return value;
  }
  return '';
}

/**
 * Tipo di feed dalla radice, con il namespace risolto. Atom: `feed` nel
 * namespace Atom, e SOLO elementi Atom contano. RSS 2.0: `rss` senza namespace
 * predefinito, e contano gli elementi senza namespace piu' `content:encoded`
 * (namespace content, dichiarato nello scope dell'elemento). RSS 1.0/RDF: `RDF`
 * nel namespace RDF, elementi nel namespace RSS 1.0 piu' `content:encoded`.
 * Gli altri elementi (`foo:link`, `media:id`, `atom:id` dentro un RSS) sono
 * estensioni e non provano l'identita' ne' portano il testo della fonte.
 */
function feedKindOf(root) {
  if (!root) return null;
  if (root.local === 'feed' && root.ns === ATOM_NS) return { kind: 'atom', ns: ATOM_NS, entry: 'entry', content: false };
  if (root.local === 'rss' && root.ns === '') return { kind: 'rss', ns: '', entry: 'item', content: true };
  if (root.local === 'RDF' && root.ns === RDF_NS) return { kind: 'rdf', ns: RSS1_NS, entry: 'item', content: true };
  return null;
}

function nativeChildren(element, feed, local) {
  return element.children.filter((child) => child.ns === feed.ns && child.local === local);
}

function collectEntries(element, feed, out = []) {
  for (const child of element.children) {
    if (child.ns === feed.ns && child.local === feed.entry) out.push(child);
    else collectEntries(child, feed, out);
  }
  return out;
}

function entryIdentity(entry, feed) {
  const urls = [];
  // `xml:base` (Atom, RDF/XML): un link relativo si rende assoluto contro la base
  // ereditata da feed, voce e dall'elemento stesso PRIMA del confronto. Una base
  // dichiarata ma non assoluta rende il link non risolvibile: la voce non puo'
  // provare l'identita' (`unresolvable`), mai ripiegare sul percorso grezzo.
  const honorsBase = feed.kind === 'atom' || feed.kind === 'rdf';
  let unresolvable = false;
  const push = (raw, base) => {
    const resolved = honorsBase ? resolveXmlLink(raw, base) : raw;
    if (resolved === null) unresolvable = true;
    else urls.push(resolved);
  };
  // `rdf:about`: attributo nel namespace RDF (qualunque prefisso dichiarato);
  // un `about` senza prefisso o di un'estensione non e' identita'.
  if (feed.kind === 'rdf') {
    const about = namespacedAttr(entry, RDF_NS, 'about');
    if (about) push(about.replace(/&amp;/g, '&'), entry.base);
  }
  for (const link of nativeChildren(entry, feed, 'link')) {
    const href = link.attrs.get('href');
    const rel = link.attrs.get('rel');
    if (href && (!rel || rel === 'alternate')) push(href.replace(/&amp;/g, '&'), link.base);
    const value = unwrapCdata(link.inner).replace(/&amp;/g, '&');
    if (value) push(value, link.base);
  }
  for (const local of ['guid', 'id']) {
    for (const element of nativeChildren(entry, feed, local)) {
      // `guid` e `id` sono identificatori, non indirizzi: un `guid isPermaLink="false"`
      // e' opaco, e un valore che non e' un URL assoluto («123») non si risolve
      // contro l'URL richiesto, o ogni voce con `guid` uguale all'ultimo segmento
      // passerebbe per la notizia richiesta. L'identita' si prova con i link effettivi.
      if (/^false$/i.test(element.attrs.get('isPermaLink') || '')) continue;
      const value = unwrapCdata(element.inner).replace(/&amp;/g, '&');
      if (/^https?:\/\//i.test(value)) urls.push(value);
    }
  }
  const rawTitle = unwrapCdata(nativeChildren(entry, feed, 'title')[0]?.inner || '');
  return { urls, unresolvable, title: htmlToText(rawTitle.includes('&lt;') ? rawTitle.replace(/&lt;/g, '<').replace(/&gt;/g, '>') : rawTitle) };
}

/** La sola voce del feed che corrisponde alla notizia; null se nessuna o piu' di una. */
function matchingFeedEntry(root, feed, ref) {
  if (!ref.known) return null;
  const verified = collectEntries(root, feed)
    .map((entry) => {
      const identity = entryIdentity(entry, feed);
      if (identity.unresolvable) return { entry, verdict: 'unknown', by: null };
      return { entry, ...verifySourceIdentity({ urls: identity.urls, titles: [identity.title] }, ref) };
    })
    .filter((item) => item.verdict === 'match');
  // Una voce provata dall'URL prevale su una provata solo dal titolo.
  const byUrl = verified.filter((item) => item.by === 'url');
  const pool = byUrl.length > 0 ? byUrl : verified;
  return pool.length === 1 ? pool[0].entry : null;
}

/**
 * Testo della SOLA voce di un feed atom/RSS/RDF che corrisponde alla notizia
 * (`opts.sourceUrl` su link/guid/id/rdf:about; il titolo identico solo per una
 * voce senza URL): content, summary, description e `content:encoded`, tutti
 * figli diretti della voce nel namespace del feed. Nessuna o piu' voci: ''.
 */
export function extractFeedText(raw, opts = {}) {
  if (!isFeedDocument(raw)) return '';
  const root = parseXml(raw);
  const feed = feedKindOf(root);
  if (!feed) return '';
  const found = matchingFeedEntry(root, feed, referenceOf(opts));
  if (!found) return '';
  const parts = [];
  for (const field of found.children) {
    const native = field.ns === feed.ns && ['content', 'summary', 'description'].includes(field.local);
    const encoded = feed.content && field.ns === CONTENT_NS && field.local === 'encoded';
    if (!native && !encoded) continue;
    const inner = unwrapCdata(field.inner);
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

/** Il risultato principale ha identita' verificata? Stessa funzione delle estrazioni alternative, sulla pagina. */
function primaryPageVerified(html, ref) {
  if (!ref.known || typeof html !== 'string' || !html) return false;
  let identity;
  try { identity = pageIdentity(quietDom(html).window.document, ref); } catch { return false; }
  if (identity === 'match') return true;
  if (identity === 'mismatch') return false;
  // Nessun canonical/og:url ne' titolo che la provi: vale solo l'indirizzo
  // scaricato, che deve essere quello richiesto (nessun redirect altrove).
  return ref.requested.size > 0 && !ref.redirected;
}

/**
 * Risultato principale con il JSON-LD sotto la stessa verifica: se
 * l'estrattore ha preso il corpo da un nodo, quel nodo deve passare
 * `verifySourceIdentity`; altrimenti si usa il nodo verificato piu' lungo, e
 * senza nodi validi si ripete l'estrazione senza JSON-LD (mai il testo di un
 * nodo non provato).
 */
const LD_JSON_SCRIPT_RX = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script\s*>/gi;

function verifiedPrimary(html, opts, ref, primary) {
  if (primary.method !== 'jsonld') return primary;
  const maxChars = Number(opts.maxChars || 8000);
  let document;
  try { document = quietDom(html).window.document; } catch { return { text: '', method: 'empty', paragraphCount: 0 }; }
  const node = verifiedJsonLdBody(document, ref);
  // Sul sorgente grezzo, non sul DOM riserializzato: `scriptingDisabled` legge i `<noscript>` dal markup originale.
  const withoutLd = () => extractArticleText(html.replace(LD_JSON_SCRIPT_RX, ''), opts);
  if (!node) return withoutLd();
  const text = capExtractedText(node.text, maxChars);
  return { text, method: 'jsonld', paragraphCount: text.split(/[.!?]\s+/).length, publishedAt: node.publishedAt || withoutLd().publishedAt };
}

/** I metodi dell'estrattore principale che filtrano il testo (gli altri, `og-fallback`/`naive-fallback`/`empty`, no). */
const EDITORIAL_PRIMARY_METHODS = new Set(['jsonld', 'article-tag', 'main-tag']);

/** Il testo FILTRATO piu' lungo fra i recuperi alternativi (JSON-LD verificato, meta e paragrafi della radice), o `null`. */
function bestRecoveryCandidate(html, ref, maxChars) {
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
  return best;
}

function identityRejected(primaryChars) {
  return { text: '', method: 'identity-rejected', paragraphCount: 0, recovered: false, usable: false, primaryChars };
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
  // Il redirect alla radice o a un percorso genitore: la pagina scaricata non e'
  // la notizia, qualunque cosa contenga.
  if (ref.finalRejected) return identityRejected(0);
  const rawPrimary = extractArticleText(html, opts);
  const primary = verifiedPrimary(html, opts, ref, rawPrimary);
  const primaryChars = String(primary.text || '').length;
  if (primaryChars >= MIN_USEFUL_SOURCE_CHARS) {
    // La lunghezza e' necessaria, non sufficiente: il risultato principale deve
    // provare di essere la notizia richiesta, sul nodo JSON-LD da cui ha preso il
    // testo oppure sulla pagina. Se non lo prova, il testo si scarta (fail-closed)
    // e la bozza ricade sul percorso senza testo della fonte.
    if (primary.method !== 'jsonld' && !primaryPageVerified(html, ref)) return identityRejected(primaryChars);
    // `og-fallback` e `naive-fallback` non filtrano navigazione, teaser o banner, e l'identita' della pagina non dice nulla
    // sul testo: se la pagina offre un testo FILTRATO (JSON-LD verificato, meta e paragrafi della radice editoriale) vince
    // quello; il primario non filtrato resta solo quando non c'e' di meglio (come prima di questa PR).
    if (!EDITORIAL_PRIMARY_METHODS.has(primary.method)) {
      const filtered = bestRecoveryCandidate(html, ref, maxChars);
      if (filtered && filtered.text.length >= MIN_USEFUL_SOURCE_CHARS) {
        return {
          text: filtered.text,
          method: `recovered:${filtered.method}`,
          paragraphCount: filtered.text.split(/\n\n/).length,
          publishedAt: primary.publishedAt,
          recovered: true,
          usable: true,
          primaryChars,
        };
      }
    }
    return { ...primary, recovered: false, usable: true, primaryChars };
  }

  const best = bestRecoveryCandidate(html, ref, maxChars);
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

export default { MIN_USEFUL_SOURCE_CHARS, verifySourceIdentity, normalizeSourceUrl, normalizeSourceTitle, extractFeedText, extractArticleTextRecovering };
