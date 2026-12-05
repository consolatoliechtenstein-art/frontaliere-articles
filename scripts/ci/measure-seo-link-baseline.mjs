#!/usr/bin/env node
/**
 * M7 (Search Console per sezione) e M8 (link interni / keyword matching) del
 * piano cadenza (§10.1, F6.1). Strumento di SOLA MISURA: legge l'API pubblicata,
 * Search Console (service account) e le pagine IT live; non scrive nulla.
 *
 *   node scripts/ci/measure-seo-link-baseline.mjs --end 2026-11-27 --output out.json
 *
 * Credenziali: GOOGLE_APPLICATION_CREDENTIALS, altrimenti
 * ~/.config/frontaliere/sa-frontaliere-ticino.json. Mai stampate.
 * Esce 0 anche con GSC non disponibile (il blocco M7 riporta `error`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../host/cantonSectionsBootstrap.mjs';
import { ARTICLE_SECTION_CORE_ALL } from '../../engine/shared/articleSectionCore.mjs';
import { getServiceAccountAccessToken } from '../../generator/scripts/lib/google-service-account-token.mjs';
import { corpusPagesBase } from '../lib/corpus-repository.mjs';

const API_BASE = process.env.SECTION_CADENCE_API_BASE || corpusPagesBase();
const SITE_BASE = process.env.SECTION_CADENCE_SITE_BASE || 'https://frontaliereticino.ch';
const SITE_HOSTS = new Set(['frontaliereticino.ch', 'www.frontaliereticino.ch']);
const GSC_SITE = 'sc-domain:frontaliereticino.ch';
const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TIME_ZONE = 'Europe/Zurich';
// La produzione dà 403 allo UA di default di Node: UA descrittivo.
const USER_AGENT = 'Mozilla/5.0 (compatible; SeoLinkMeasure/1.0; +https://frontaliereticino.ch)';
const LOCALES = ['it', 'en', 'de', 'fr'];
const MAX_CONCURRENCY = 8;
const DAY_MS = 86400000;

// ---------------------------------------------------------------- utilità

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i += 1; }
  }
  return args;
}

export function zurichDate(date) {
  const parts = new Intl.DateTimeFormat('en-CA-u-hc-h23', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${v.year}-${v.month}-${v.day}`;
}

export function dateOnly(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : zurichDate(parsed);
}

export function addDays(day, delta) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next; next += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Campione deterministico: tutti se ≤ max, altrimenti `max` a caso con seed fisso (Fisher-Yates). */
export function seededSample(items, max, seed) {
  if (items.length <= max) return [...items];
  const rand = mulberry32(hashString(seed));
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, max);
}

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const ratio = (a, b) => (b > 0 ? round(a / b, 4) : null);

async function httpGet(url, { redirect = 'manual', accept = '*/*', retries = 3, timeoutMs = 25000 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { redirect, signal: controller.signal, headers: { 'user-agent': USER_AGENT, accept } });
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        await response.arrayBuffer().catch(() => {});
        await sleep(600 * 2 ** attempt + Math.floor(Math.random() * 300));
        continue;
      }
      const body = response.status >= 300 && response.status < 400 ? '' : await response.text();
      return { status: response.status, location: response.headers.get('location'), body };
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(600 * 2 ** attempt + Math.floor(Math.random() * 300));
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: 0, location: null, body: '', error: String(lastError?.message || lastError) };
}

// ---------------------------------------------------------------- corpus (API pubblicata)

async function readPublishedApi() {
  const files = ['manifest.json', 'articles.json', 'swiss-articles.json', 'canton-articles.json', 'slugs.json'];
  const values = await mapLimit(files, 5, async (name) => {
    const res = await httpGet(`${API_BASE}/${name}`, { redirect: 'follow', accept: 'application/json' });
    if (res.status !== 200) throw new Error(`${name}: HTTP ${res.status}`);
    return [name, JSON.parse(res.body)];
  });
  const api = Object.fromEntries(values);
  if (!api['manifest.json']?.commit || api['slugs.json']?.commit !== api['manifest.json'].commit) {
    throw new Error('manifest e slugs non coerenti (commit diverso): API in aggiornamento, riprovare');
  }
  return api;
}

function slugMapForSection(section, slugs) {
  if (section === 'frontaliere') return slugs.blog;
  if (section === 'svizzera') return slugs.swiss;
  return slugs.cantons?.[section] || {};
}

/** Registro articoli: una riga per (sezione, id) con data Zurich e slug per lingua. */
export function buildArticleRegistry(api) {
  const rows = [
    ...api['articles.json'].map((a) => [a, 'frontaliere']),
    ...api['swiss-articles.json'].map((a) => [a, 'svizzera']),
    ...api['canton-articles.json'].map((a) => [a, a.section]),
  ];
  const articles = [];
  const skipped = [];
  for (const [row, section] of rows) {
    const core = ARTICLE_SECTION_CORE_ALL[section];
    const slugs = slugMapForSection(section, api['slugs.json'])[row?.id];
    const publishedDate = dateOnly(row?.date ?? row?.datePublished);
    if (!row?.id || !core || !slugs?.it || !publishedDate) {
      skipped.push({ section, id: row?.id || null, reason: !core ? 'section' : !slugs?.it ? 'slug' : !publishedDate ? 'date' : 'id' });
      continue;
    }
    articles.push({
      key: `${section}:${row.id}`, id: row.id, section, publishedDate,
      slugs, urlIt: `${SITE_BASE}/${core.indexSlug.it}/${slugs.it}/`,
    });
  }
  return { articles, skipped };
}

/** Indici di lookup: alias di hub (per lingua) -> sezione; (lingua, sezione, slug) -> articolo. */
export function buildLookups(articles) {
  const aliasToSection = new Map();
  for (const [section, core] of Object.entries(ARTICLE_SECTION_CORE_ALL)) {
    for (const locale of LOCALES) aliasToSection.set(core.indexSlug[locale], { section, locale });
  }
  const bySlug = new Map();
  for (const article of articles) {
    for (const locale of LOCALES) {
      const slug = article.slugs[locale];
      if (slug) bySlug.set(`${locale}|${article.section}|${slug}`, article);
    }
  }
  return { aliasToSection, bySlug };
}

const LOCALE_PREFIX = /^\/(en|de|fr)(?=\/|$)/;

/** Pathname (con o senza prefisso lingua) -> articolo del registro, oppure null. */
export function articleFromPath(pathname, lookups) {
  const locale = pathname.match(LOCALE_PREFIX)?.[1] || 'it';
  const rest = pathname.replace(LOCALE_PREFIX, '');
  const [, alias, slug] = rest.split('/');
  const hit = lookups.aliasToSection.get(alias);
  if (!hit || !slug) return null;
  return lookups.bySlug.get(`${locale}|${hit.section}|${slug}`) || null;
}

// ---------------------------------------------------------------- M7: Search Console

async function gscToken() {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const fallback = path.join(os.homedir(), '.config', 'frontaliere', 'sa-frontaliere-ticino.json');
    if (fs.existsSync(fallback)) process.env.GOOGLE_APPLICATION_CREDENTIALS = fallback;
  }
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error('nessuna credenziale service account (GOOGLE_APPLICATION_CREDENTIALS)');
  let creds;
  try {
    creds = JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
  } catch {
    throw new Error('credenziale service account illeggibile (GOOGLE_APPLICATION_CREDENTIALS)');
  }
  const token = await getServiceAccountAccessToken(creds, GSC_SCOPE);
  if (!token) throw new Error('token GSC non ottenuto');
  return token;
}

async function gscQuery(token, body) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE)}/searchAnalytics/query`;
  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) return await res.json();
      const text = await res.text();
      lastError = new Error(`GSC ${res.status}: ${text.slice(0, 160)}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (error) { lastError = error; }
    await sleep(1000 * 2 ** attempt);
  }
  throw lastError;
}

/** Sweep paginato; `truncated` se si raggiunge il tetto di pagine con l'ultima piena. */
async function gscSweep(token, body, { rowLimit = 25000, maxPages = 12 } = {}) {
  const rows = [];
  let truncated = false;
  for (let page = 0; page < maxPages; page += 1) {
    const data = await gscQuery(token, { ...body, rowLimit, startRow: page * rowLimit });
    const batch = data.rows || [];
    rows.push(...batch);
    if (batch.length < rowLimit) return { rows, truncated: false };
    if (page === maxPages - 1) truncated = true;
  }
  return { rows, truncated };
}

const pageFilter = (expression) => ({ dimensionFilterGroups: [{ filters: [{ dimension: 'page', operator: 'contains', expression }] }] });

function pathOfPage(value) {
  try { return new URL(value).pathname; } catch { return value.startsWith('/') ? value : ''; }
}

function accumulate(target, row) {
  target.clicks += row.clicks || 0;
  target.impressions += row.impressions || 0;
  target.positionWeighted += (row.position || 0) * (row.impressions || 0);
}

function finish(acc) {
  return {
    clicks: acc.clicks,
    impressions: acc.impressions,
    ctr: ratio(acc.clicks, acc.impressions),
    position: acc.impressions > 0 ? round(acc.positionWeighted / acc.impressions, 2) : null,
  };
}

/**
 * Funzione pura: righe GSC (page,date) già mappate -> M7 per sezione.
 * `rowsBySection[section]` = [{ articleKey, date, clicks, impressions, position }]
 */
export function summarizeM7({ registry, rowsBySection, sections, windowFrom, windowTo, pubFrom, pubTo, dataThrough }) {
  const windowDays = daysBetween(windowFrom, windowTo);
  const out = {};
  for (const section of sections) {
    const rows = rowsBySection[section] || [];
    const perDay = new Map(windowDays.map((day) => [day, { clicks: 0, impressions: 0, positionWeighted: 0 }]));
    const total = { clicks: 0, impressions: 0, positionWeighted: 0 };
    const firstImpression = new Map();
    for (const row of rows) {
      if (row.impressions > 0) {
        const prev = firstImpression.get(row.articleKey);
        if (!prev || row.date < prev) firstImpression.set(row.articleKey, row.date);
      }
      const bucket = perDay.get(row.date);
      if (!bucket) continue;
      accumulate(bucket, row);
      accumulate(total, row);
    }
    const cohort = registry.filter((a) => a.section === section && a.publishedDate >= pubFrom && a.publishedDate <= pubTo);
    let withImpression = 0; let complete = 0; let withImpressionComplete = 0;
    for (const article of cohort) {
      const first = firstImpression.get(article.key);
      const hit = Boolean(first && first >= article.publishedDate && first <= addDays(article.publishedDate, 7));
      const isComplete = dataThrough >= addDays(article.publishedDate, 7);
      if (hit) withImpression += 1;
      if (isComplete) { complete += 1; if (hit) withImpressionComplete += 1; }
    }
    out[section] = {
      total: finish(total),
      clicksPerWeek: round(total.clicks / (windowDays.length / 7), 1),
      articlesWithImpressionsInWindow: new Set(rows.filter((r) => r.date >= windowFrom && r.date <= windowTo && r.impressions > 0).map((r) => r.articleKey)).size,
      daily: windowDays.map((day) => ({ date: day, ...(day <= dataThrough ? finish(perDay.get(day)) : { clicks: null, impressions: null, ctr: null, position: null }) })),
      newArticlesCohort: {
        publishedFrom: pubFrom, publishedTo: pubTo, articles: cohort.length,
        withImpressionWithin7d: withImpression, share: ratio(withImpression, cohort.length),
        windowCompleteArticles: complete, withImpressionAmongComplete: withImpressionComplete, shareAmongComplete: ratio(withImpressionComplete, complete),
      },
    };
  }
  return out;
}

async function collectM7({ registry, lookups, sections, windowFrom, windowTo, pubFrom, pubTo, topQueryCount, onlyAliases }) {
  const token = await gscToken();
  const fetchFrom = pubFrom < windowFrom ? pubFrom : windowFrom;
  const rowsBySection = Object.fromEntries(sections.map((s) => [s, []]));
  const queryAgg = Object.fromEntries(sections.map((s) => [s, new Map()]));
  const diagnostics = { aliasesQueried: 0, truncated: [], unmappedPageRows: 0, unmappedClicks: 0, mappedRows: 0 };
  let maxDate = null;
  const jobs = [];
  for (const section of sections) {
    for (const locale of LOCALES) jobs.push({ section, alias: ARTICLE_SECTION_CORE_ALL[section].indexSlug[locale] });
  }
  await mapLimit(jobs.filter((j) => !onlyAliases || onlyAliases.includes(j.alias)), 3, async ({ section, alias }) => {
    diagnostics.aliasesQueried += 1;
    const pages = await gscSweep(token, { startDate: fetchFrom, endDate: windowTo, dimensions: ['page', 'date'], ...pageFilter(`/${alias}/`) });
    if (pages.truncated) diagnostics.truncated.push(`${alias}:page-date`);
    for (const row of pages.rows) {
      const [page, date] = row.keys;
      const article = articleFromPath(pathOfPage(page), lookups);
      if (!article || article.section !== section) {
        diagnostics.unmappedPageRows += 1; diagnostics.unmappedClicks += row.clicks || 0; continue;
      }
      diagnostics.mappedRows += 1;
      if (!maxDate || date > maxDate) maxDate = date;
      rowsBySection[section].push({ articleKey: article.key, date, clicks: row.clicks || 0, impressions: row.impressions || 0, position: row.position || 0 });
    }
    const queries = await gscSweep(token, { startDate: windowFrom, endDate: windowTo, dimensions: ['query', 'page'], ...pageFilter(`/${alias}/`) }, { maxPages: 8 });
    if (queries.truncated) diagnostics.truncated.push(`${alias}:query-page`);
    for (const row of queries.rows) {
      const [query, page] = row.keys;
      const article = articleFromPath(pathOfPage(page), lookups);
      if (!article || article.section !== section) continue;
      const bucket = queryAgg[section].get(query) || { clicks: 0, impressions: 0, positionWeighted: 0, pages: new Set() };
      accumulate(bucket, row); bucket.pages.add(article.key);
      queryAgg[section].set(query, bucket);
    }
  });
  const dataThrough = maxDate || windowTo;
  const perSection = summarizeM7({ registry, rowsBySection, sections, windowFrom, windowTo, pubFrom, pubTo, dataThrough });
  for (const section of sections) {
    perSection[section].topQueries = [...queryAgg[section].entries()]
      .map(([query, b]) => ({ query, ...finish(b), articles: b.pages.size }))
      .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
      .slice(0, topQueryCount);
  }
  // Pagine non-articolo più cliccate (candidati controllo M8).
  let topPages = [];
  try {
    const top = await gscSweep(token, { startDate: windowFrom, endDate: windowTo, dimensions: ['page'] }, { maxPages: 2 });
    topPages = top.rows.map((r) => ({ path: pathOfPage(r.keys[0]), clicks: r.clicks || 0, impressions: r.impressions || 0 })).sort((a, b) => b.clicks - a.clicks).slice(0, 400);
  } catch (error) { diagnostics.topPagesError = String(error.message || error); }
  return { dataThrough, requestedThrough: windowTo, lagDays: daysBetween(dataThrough, windowTo).length - 1, diagnostics, perSection, topPages };
}

// ---------------------------------------------------------------- M8: link interni

const STOPWORDS = new Set((
  'della delle degli dello dell alla alle agli allo come cosa dove quando perche sono sulla sulle nella nelle negli '
  + 'dalla dalle dagli anche tutti tutto tutte questo questa questi queste quale quali nuovo nuova nuovi nuove '
  + 'with from that this what when where which your into about more have been will their they them than then '
  + 'und der die das den dem des ein eine einer eines mit von fuer für auf bei nach wie was wer wann '
  + 'les des une dans pour avec sur par sont comme quoi quel quelle plus aux ses ces cette qui que'
).split(/\s+/));
// Termini presenti in quasi ogni pagina del sito: non provano una corrispondenza.
const GENERIC_TERMS = new Set(['frontaliere', 'frontalieri', 'frontaliera', 'articoli', 'articolo', 'guida', 'leggi', 'scopri', 'calcola']);

export function normalizeText(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function keywordTokens(text) {
  return new Set(normalizeText(text).split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !STOPWORDS.has(t)));
}

const stem = (token) => token.slice(0, 5);

/** Ancora e destinazione condividono almeno una keyword (match per radice di 5 lettere). */
export function sharedKeywords(anchorText, destinationText) {
  const destination = new Set([...keywordTokens(destinationText)].map(stem));
  const shared = [];
  for (const token of keywordTokens(anchorText)) if (destination.has(stem(token))) shared.push(token);
  const specific = shared.filter((t) => !GENERIC_TERMS.has(t));
  return { shared, specific };
}

function decodeEntities(text) {
  return String(text)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

const stripTags = (html) => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Valore di un attributo HTML, con virgolette singole, doppie o assenti (l'HTML servito è minificato). */
export function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

export function extractHead(html) {
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((tag) => /^canonical$/i.test(attr(tag, 'rel') || ''));
  const canonical = canonicalTag ? attr(canonicalTag, 'href') || null : null;
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s*[|–-]\s*Frontaliere Ticino\s*$/i, '');
  const h1 = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const timeTag = [...html.matchAll(/<time\b[^>]*>/gi)].map((m) => m[0]).find((tag) => attr(tag, 'itemprop') === 'datePublished');
  const datePublished = (timeTag && attr(timeTag, 'datetime')) || html.match(/"datePublished"\s*:\s*"([^"]+)"/i)?.[1] || null;
  return { canonical: canonical ? decodeEntities(canonical) : null, title, h1, datePublished };
}

/**
 * Estrae i link del contenuto di una pagina articolo (o di una pagina qualsiasi).
 * `zone`: body (testo articolo), related (blocco «Articoli correlati»),
 * boilerplate (trasparenza editoriale). Menu/nav/footer/varianti lingua esclusi.
 */
export function extractContentLinks(html) {
  let region = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
  const articleStart = region.search(/<article\b/i);
  if (articleStart >= 0) {
    const end = region.search(/<\/article>/i);
    region = region.slice(articleStart, end > articleStart ? end : undefined);
  } else {
    const mainStart = region.search(/<main\b/i);
    if (mainStart >= 0) region = region.slice(mainStart);
  }
  region = region.replace(/<nav\b[\s\S]*?<\/nav>/gi, '').replace(/<footer\b[\s\S]*?<\/footer>/gi, '').replace(/<header\b[\s\S]*?<\/header>/gi, '');
  const zones = [];
  const take = (regex, zone) => {
    region = region.replace(regex, (match) => { zones.push({ zone, html: match }); return ' '; });
  };
  take(/<section\b[^>]*data-article-related=["']true["'][^>]*>[\s\S]*?<\/section>/gi, 'related');
  take(/<aside\b[^>]*class=["'][^"']*article-transparency[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi, 'boilerplate');
  zones.push({ zone: 'body', html: region });
  const links = [];
  for (const { zone, html: fragment } of zones) {
    for (const match of fragment.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = attr(match[1], 'href');
      if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href.trim())) continue;
      links.push({ zone, href: decodeEntities(href.trim()), text: stripTags(match[2]), rel: attr(match[1], 'rel') || '' });
    }
  }
  return links;
}

const BOILERPLATE_PATHS = /^\/(metodologia|correzioni|chi-siamo|contattaci|privacy|cookie|termini|autori)(\/|$)/;
const HUB_SEGMENTS = new Set(['argomenti', 'themen', 'topics', 'sujets', 'tutti', 'all', 'alle', 'tous']);
// Pagine lavoro / ricerca lavoro (IT, i link delle pagine IT sono sempre IT).
const JOB_PATHS = /^\/(cerca-lavoro|lavoro|lavori|offerte-lavoro|agenzie-del-lavoro|concorsi-pubblici|stage|contratti-lavoro|mercato-lavoro|aziende|aziende-che-assumono)(-[a-z0-9-]*)?(\/|$)/;

/**
 * Classifica un href interno. Ritorna { kind, ... } con kind in
 * article-same-section | article-other-section | article-unindexed | hub | job | boilerplate | site | self.
 */
export function classifyInternal(pathname, { selfPath, selfSection }, lookups) {
  const rest = pathname.replace(LOCALE_PREFIX, '') || '/';
  if (pathname === selfPath) return { kind: 'self' };
  const segs = rest.split('/');
  const hit = lookups.aliasToSection.get(segs[1]);
  if (hit) {
    if (!segs[2] || HUB_SEGMENTS.has(segs[2])) return { kind: 'hub', section: hit.section };
    const article = articleFromPath(pathname, lookups);
    if (article) {
      const sameSection = article.section === selfSection;
      return { kind: sameSection ? 'article-same-section' : 'article-other-section', section: article.section, articleKey: article.key, crossType: sameSection ? null : (article.section.startsWith('canton-') ? 'canton' : 'nazionale') };
    }
    return { kind: 'article-unindexed', section: hit.section };
  }
  if (BOILERPLATE_PATHS.test(rest)) return { kind: 'boilerplate' };
  if (JOB_PATHS.test(rest)) return { kind: 'job', jobKind: rest.split('/')[1].replace(/-.*/, '') };
  return { kind: 'site', siteSection: rest === '/' ? 'home' : rest.split('/')[1] };
}

export function normalizeInternalUrl(href, pageUrl) {
  let url;
  try { url = new URL(href, pageUrl); } catch { return null; }
  if (!SITE_HOSTS.has(url.hostname)) return { external: true, host: url.hostname };
  return { external: false, pathname: url.pathname, url: `${SITE_BASE}${url.pathname}` };
}

function canonicalOk(canonical, expectedUrl) {
  if (!canonical) return false;
  try {
    const a = new URL(canonical); const b = new URL(expectedUrl);
    return SITE_HOSTS.has(a.hostname) && a.pathname === b.pathname;
  } catch { return false; }
}

/** Cache di destinazioni verificate (GET una volta per URL). */
function createVerifier(concurrency) {
  const cache = new Map();
  const verifyOne = async (url) => {
    const res = await httpGet(url, { redirect: 'manual', accept: 'text/html' });
    const head = res.status === 200 ? extractHead(res.body) : { canonical: null, title: '', h1: '' };
    return {
      url, status: res.status, location: res.location || null, error: res.error || null,
      canonical: head.canonical, canonicalOk: res.status === 200 ? canonicalOk(head.canonical, url) : false,
      title: head.title, h1: head.h1,
    };
  };
  return {
    cache,
    async verifyAll(urls) {
      const todo = [...new Set(urls)].filter((u) => !cache.has(u));
      await mapLimit(todo, concurrency, async (url) => { cache.set(url, await verifyOne(url)); });
    },
    get: (url) => cache.get(url),
  };
}

function emptyCounts() {
  return { articleSame: 0, articleOther: 0, articleOtherNazionale: 0, articleOtherCanton: 0, articleUnindexed: 0, hub: 0, job: 0, site: 0, boilerplate: 0, external: 0 };
}

function bump(counts, cls) {
  if (cls.external) { counts.external += 1; return; }
  switch (cls.kind) {
    case 'article-same-section': counts.articleSame += 1; break;
    case 'article-other-section':
      counts.articleOther += 1;
      if (cls.crossType === 'canton') counts.articleOtherCanton += 1; else counts.articleOtherNazionale += 1;
      break;
    case 'article-unindexed': counts.articleUnindexed += 1; break;
    case 'hub': counts.hub += 1; break;
    case 'job': counts.job += 1; break;
    case 'site': counts.site += 1; break;
    case 'boilerplate': counts.boilerplate += 1; break;
    default: break;
  }
}

/** Estrae e classifica i link di una pagina già scaricata. */
export function analyzePage({ pageUrl, html, selfSection }, lookups) {
  const selfPath = new URL(pageUrl).pathname;
  return extractContentLinks(html).map((link) => {
    const normalized = normalizeInternalUrl(link.href, pageUrl);
    if (!normalized) return { ...link, cls: { kind: 'invalid' } };
    if (normalized.external) return { ...link, cls: { kind: 'external', external: true, host: normalized.host } };
    // Endpoint Cloudflare (email obfuscation), non è una destinazione del sito.
    if (normalized.pathname.startsWith('/cdn-cgi/')) return { ...link, cls: { kind: 'external', external: true, host: 'cloudflare-cdn-cgi' } };
    return { ...link, url: normalized.url, pathname: normalized.pathname, cls: classifyInternal(normalized.pathname, { selfPath, selfSection }, lookups) };
  });
}

async function collectHub(section, hubPages, concurrency) {
  const alias = ARTICLE_SECTION_CORE_ALL[section].indexSlug.it;
  const pages = [];
  const seen = new Set();
  const queue = [`${SITE_BASE}/${alias}/`, `${SITE_BASE}/${alias}/tutti/`];
  while (queue.length && pages.length < hubPages + 2) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const res = await httpGet(url, { redirect: 'manual', accept: 'text/html' });
    if (res.status !== 200) { pages.push({ url, status: res.status, html: '' }); continue; }
    pages.push({ url, status: 200, html: res.body });
    for (const m of res.body.matchAll(/href=["']?(\/[^"'#?\s>]*\/tutti\/page-\d+\/)/g)) {
      const next = `${SITE_BASE}${m[1]}`;
      if (m[1].startsWith(`/${alias}/`) && !seen.has(next) && !queue.includes(next) && queue.length + pages.length < hubPages + 2) queue.push(next);
    }
  }
  void concurrency;
  return pages;
}

const pctl = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};

async function collectM8({ registry, lookups, sections, endDate, linkDays, sampleMax, seed, concurrency, hubPages, topPages, controlOverrides }) {
  const from = addDays(endDate, -(linkDays - 1));
  const verifier = createVerifier(concurrency);
  const sampleBySection = {};
  const candidatesBySection = {};
  for (const section of sections) {
    const candidates = registry.filter((a) => a.section === section && a.publishedDate >= from && a.publishedDate <= endDate).sort((a, b) => a.key.localeCompare(b.key));
    candidatesBySection[section] = candidates.length;
    sampleBySection[section] = seededSample(candidates, sampleMax, `${seed}:${section}`);
  }
  const sample = sections.flatMap((s) => sampleBySection[s]);
  const sampleKeys = new Set(sample.map((a) => a.key));

  // 1) pagine campione (pagina IT live)
  const pages = await mapLimit(sample, concurrency, async (article) => {
    const res = await httpGet(article.urlIt, { redirect: 'manual', accept: 'text/html' });
    const head = res.status === 200 ? extractHead(res.body) : { canonical: null, title: '', h1: '', datePublished: null };
    const ok = res.status === 200 && canonicalOk(head.canonical, article.urlIt);
    return { article, status: res.status, canonicalOk: ok, head, links: res.status === 200 ? analyzePage({ pageUrl: article.urlIt, html: res.body, selfSection: article.section }, lookups) : [], bytes: res.body.length };
  });

  // 2) hub di sezione
  const hubBySection = {};
  for (const section of sections) hubBySection[section] = await collectHub(section, hubPages, concurrency);

  // 3) pagine di controllo: 3 pagine lavoro + 3 pagine del sito ad alto traffico (GSC), o override
  const classifyPath = (p) => classifyInternal(p, { selfPath: '', selfSection: null }, lookups).kind;
  const itPaths = topPages.filter((p) => !LOCALE_PREFIX.test(p.path));
  const FALLBACK_JOBS = ['/cerca-lavoro-ticino/', '/lavoro-ticino-infermiere/', '/agenzie-del-lavoro-lugano/'];
  const FALLBACK_SITE = ['/', '/calcola-stipendio/', '/guida-frontaliere/'];
  const hasTop = itPaths.length > 0;
  const jobPaths = controlOverrides.jobs || (!hasTop ? FALLBACK_JOBS : itPaths.filter((p) => classifyPath(p.path) === 'job' && p.path.split('/').filter(Boolean).length === 1).slice(0, 3).map((p) => p.path));
  const sitePaths = controlOverrides.site || (!hasTop ? FALLBACK_SITE : itPaths.filter((p) => classifyPath(p.path) === 'site' && !/^\/(calcola-stipendio\/.+)/.test(p.path)).slice(0, 3).map((p) => p.path));
  const controlTargets = [...jobPaths.map((p) => ({ path: p, group: 'job' })), ...sitePaths.map((p) => ({ path: p, group: 'site' }))];
  const controlPages = await mapLimit(controlTargets, concurrency, async ({ path: p, group }) => {
    const url = `${SITE_BASE}${p}`;
    const res = await httpGet(url, { redirect: 'manual', accept: 'text/html' });
    return { path: p, group, url, status: res.status, links: res.status === 200 ? analyzePage({ pageUrl: url, html: res.body, selfSection: null }, lookups) : [] };
  });

  // 4) verifica unica delle destinazioni interne (stato, canonical, titolo)
  const destinations = [];
  for (const p of pages) for (const l of p.links) if (l.url && l.cls.kind !== 'self' && l.cls.kind !== 'boilerplate') destinations.push(l.url);
  await verifier.verifyAll(destinations);

  // 5) metriche per articolo
  const inbound = new Map(); // articleKey -> { article:Set, hub:Set, control:Set }
  const addInbound = (key, kind, source) => {
    const entry = inbound.get(key) || { article: new Set(), hub: new Set(), control: new Set() };
    entry[kind].add(source); inbound.set(key, entry);
  };
  for (const p of pages) for (const l of p.links) if (l.cls.articleKey && l.cls.articleKey !== p.article.key && l.zone !== 'boilerplate') addInbound(l.cls.articleKey, 'article', p.article.key);
  const hubLinkSummary = {};
  for (const section of sections) {
    let hubArticleLinks = 0;
    for (const hubPage of hubBySection[section]) {
      if (hubPage.status !== 200) continue;
      for (const m of hubPage.html.matchAll(/<a\b([^>]*)>/gi)) {
        const href = attr(m[1], 'href');
        if (!href) continue;
        const article = articleFromPath(href.split(/[?#]/)[0], lookups);
        if (!article) continue;
        hubArticleLinks += 1;
        addInbound(article.key, 'hub', `${section}:${hubPage.url}`);
      }
    }
    hubLinkSummary[section] = { pagesFetched: hubBySection[section].filter((h) => h.status === 200).length, pagesFailed: hubBySection[section].filter((h) => h.status !== 200).map((h) => ({ url: h.url, status: h.status })), articleLinks: hubArticleLinks };
  }
  for (const c of controlPages) for (const l of c.links) if (l.cls.articleKey) addInbound(l.cls.articleKey, 'control', c.path);

  const articleRecords = pages.map((p) => {
    const counts = emptyCounts();
    const countsRelated = emptyCounts();
    const broken = []; const canonicalMismatch = []; const redirects = [];
    let anchorsChecked = 0; let anchorsWithKeyword = 0; let anchorsAreTitle = 0; let bodyAnchorsChecked = 0; let bodyAnchorsWithKeyword = 0;
    const contentLinks = p.links.filter((l) => l.zone !== 'boilerplate');
    for (const l of contentLinks) {
      bump(l.zone === 'body' ? counts : countsRelated, l.cls);
      if (!l.url || l.cls.kind === 'self') continue;
      const dest = verifier.get(l.url);
      if (dest) {
        if (dest.status === 301 || dest.status === 302 || dest.status === 308 || dest.status === 307) redirects.push({ url: l.url, status: dest.status, location: dest.location });
        else if (dest.status !== 200) broken.push({ url: l.url, status: dest.status, error: dest.error || undefined, zone: l.zone });
        else if (!dest.canonicalOk) canonicalMismatch.push({ url: l.url, canonical: dest.canonical, zone: l.zone });
      }
      const destinationText = `${dest?.title || ''} ${dest?.h1 || ''} ${decodeURIComponent(l.pathname).replace(/[-/]/g, ' ')}`;
      const { specific } = sharedKeywords(l.text, destinationText);
      const normAnchor = normalizeText(l.text).replace(/[^a-z0-9]+/g, ' ').trim();
      const normTitle = normalizeText(`${dest?.h1 || ''}`).replace(/[^a-z0-9]+/g, ' ').trim();
      const isTitle = normAnchor.length >= 12 && normTitle.length > 0 && (normTitle.startsWith(normAnchor.slice(0, 40)) || normAnchor.startsWith(normTitle.slice(0, 40)));
      anchorsChecked += 1;
      if (specific.length) anchorsWithKeyword += 1;
      if (isTitle) anchorsAreTitle += 1;
      if (l.zone === 'body') { bodyAnchorsChecked += 1; if (specific.length) bodyAnchorsWithKeyword += 1; }
    }
    const entry = inbound.get(p.article.key) || { article: new Set(), hub: new Set(), control: new Set() };
    return {
      key: p.article.key, section: p.article.section, url: p.article.urlIt, publishedDate: p.article.publishedDate,
      status: p.status, m1Verified: p.canonicalOk,
      body: counts, related: countsRelated,
      anchors: { checked: anchorsChecked, withSharedKeyword: anchorsWithKeyword, equalToTitle: anchorsAreTitle, bodyChecked: bodyAnchorsChecked, bodyWithSharedKeyword: bodyAnchorsWithKeyword },
      broken, canonicalMismatch, redirects,
      inbound: { fromSampleArticles: entry.article.size, fromHubPages: entry.hub.size, fromControlPages: entry.control.size },
      orphan: entry.article.size + entry.hub.size + entry.control.size === 0,
      orphanOutsideHubs: entry.article.size + entry.control.size === 0,
    };
  });

  // 6) aggregazione per sezione
  const sumField = (records, zone, field) => records.reduce((acc, r) => acc + r[zone][field], 0);
  const perSection = {};
  for (const section of sections) {
    const records = articleRecords.filter((r) => r.section === section);
    const ok = records.filter((r) => r.status === 200);
    const n = ok.length;
    const withAny = (fn) => ok.filter(fn).length;
    const totalLinks = (r) => Object.entries({ ...r.body }).reduce((acc, [k, v]) => acc + (k === 'external' || k === 'boilerplate' ? 0 : v), 0)
      + Object.entries({ ...r.related }).reduce((acc, [k, v]) => acc + (k === 'external' || k === 'boilerplate' ? 0 : v), 0);
    const anchors = ok.reduce((acc, r) => ({ checked: acc.checked + r.anchors.checked, kw: acc.kw + r.anchors.withSharedKeyword, title: acc.title + r.anchors.equalToTitle, bodyChecked: acc.bodyChecked + r.anchors.bodyChecked, bodyKw: acc.bodyKw + r.anchors.bodyWithSharedKeyword }), { checked: 0, kw: 0, title: 0, bodyChecked: 0, bodyKw: 0 });
    perSection[section] = {
      publishedInWindow: candidatesBySection[section], sampled: records.length, fetchedOk: n,
      m1VerifiedInSample: records.filter((r) => r.m1Verified).length,
      avgInternalLinksPerArticle: n ? round(ok.reduce((a, r) => a + totalLinks(r), 0) / n, 2) : null,
      avgPerArticle: {
        body: Object.fromEntries(Object.keys(emptyCounts()).map((k) => [k, n ? round(sumField(ok, 'body', k) / n, 2) : null])),
        related: Object.fromEntries(Object.keys(emptyCounts()).map((k) => [k, n ? round(sumField(ok, 'related', k) / n, 2) : null])),
      },
      articlesWith: {
        crossSectionArticle: ratio(withAny((r) => r.body.articleOther + r.related.articleOther > 0), n),
        crossSectionArticleInBody: ratio(withAny((r) => r.body.articleOther > 0), n),
        sameSectionArticle: ratio(withAny((r) => r.body.articleSame + r.related.articleSame > 0), n),
        jobLink: ratio(withAny((r) => r.body.job + r.related.job > 0), n),
        jobLinkInBody: ratio(withAny((r) => r.body.job > 0), n),
        sitePageLink: ratio(withAny((r) => r.body.site + r.related.site > 0), n),
        sitePageLinkInBody: ratio(withAny((r) => r.body.site > 0), n),
        hubLink: ratio(withAny((r) => r.body.hub + r.related.hub > 0), n),
        jobOrSiteLink: ratio(withAny((r) => r.body.job + r.related.job + r.body.site + r.related.site > 0), n),
        noInternalLinkInBody: ratio(withAny((r) => Object.entries(r.body).every(([k, v]) => k === 'external' || k === 'boilerplate' || v === 0)), n),
        relatedBlock: ratio(withAny((r) => Object.entries(r.related).some(([k, v]) => k !== 'external' && k !== 'boilerplate' && v > 0)), n),
      },
      anchors: { checked: anchors.checked, shareWithSharedKeyword: ratio(anchors.kw, anchors.checked), shareEqualToTitle: ratio(anchors.title, anchors.checked), bodyChecked: anchors.bodyChecked, bodyShareWithSharedKeyword: ratio(anchors.bodyKw, anchors.bodyChecked) },
      brokenLinks: ok.reduce((a, r) => a + r.broken.length, 0),
      canonicalMismatchLinks: ok.reduce((a, r) => a + r.canonicalMismatch.length, 0),
      redirectLinks: ok.reduce((a, r) => a + r.redirects.length, 0),
      orphans: ok.filter((r) => r.orphan).length,
      orphansOutsideHubs: ok.filter((r) => r.orphanOutsideHubs).length,
      orphanRate: ratio(ok.filter((r) => r.orphan).length, n),
      inboundP50: pctl(ok.map((r) => r.inbound.fromSampleArticles + r.inbound.fromHubPages + r.inbound.fromControlPages), 0.5),
      hub: hubLinkSummary[section],
    };
  }

  const aggregate = (() => {
    const ok = articleRecords.filter((r) => r.status === 200);
    const n = ok.length;
    return {
      sampled: articleRecords.length, fetchedOk: n,
      withCrossSectionArticle: ratio(ok.filter((r) => r.body.articleOther + r.related.articleOther > 0).length, n),
      withJobLink: ratio(ok.filter((r) => r.body.job + r.related.job > 0).length, n),
      withSitePageLink: ratio(ok.filter((r) => r.body.site + r.related.site > 0).length, n),
      withSameSectionArticle: ratio(ok.filter((r) => r.body.articleSame + r.related.articleSame > 0).length, n),
      withNoBodyInternalLink: ratio(ok.filter((r) => Object.entries(r.body).every(([k, v]) => k === 'external' || k === 'boilerplate' || v === 0)).length, n),
      brokenLinks: ok.reduce((a, r) => a + r.broken.length, 0),
      canonicalMismatchLinks: ok.reduce((a, r) => a + r.canonicalMismatch.length, 0),
      redirectLinks: ok.reduce((a, r) => a + r.redirects.length, 0),
      orphans: ok.filter((r) => r.orphan).length, orphanRate: ratio(ok.filter((r) => r.orphan).length, n),
      orphansOutsideHubs: ok.filter((r) => r.orphanOutsideHubs).length,
    };
  })();

  const controls = controlPages.map((c) => {
    const counts = emptyCounts();
    const articleDestinations = [];
    for (const l of c.links.filter((x) => x.zone !== 'boilerplate')) {
      bump(counts, l.cls);
      if (l.cls.articleKey) articleDestinations.push(l.cls.articleKey);
    }
    const unique = [...new Set(articleDestinations)];
    const recentKeys = new Set(registry.filter((a) => a.publishedDate >= from && a.publishedDate <= endDate).map((a) => a.key));
    const articleDates = unique.map((key) => registry.find((a) => a.key === key)?.publishedDate).filter(Boolean).sort();
    return {
      path: c.path, group: c.group, status: c.status, internalLinks: counts,
      linksToArticles: counts.articleSame + counts.articleOther + counts.articleUnindexed,
      uniqueArticleDestinations: unique.length,
      uniqueArticlesPublishedInWindow: unique.filter((k) => recentKeys.has(k)).length,
      uniqueArticlesInSample: unique.filter((k) => sampleKeys.has(k)).length,
      newestLinkedArticle: articleDates.at(-1) || null, oldestLinkedArticle: articleDates[0] || null,
    };
  });

  const allBroken = articleRecords.flatMap((r) => r.broken.map((b) => ({ from: r.url, ...b })));
  const allCanonical = articleRecords.flatMap((r) => r.canonicalMismatch.map((b) => ({ from: r.url, ...b })));
  const allRedirects = articleRecords.flatMap((r) => r.redirects.map((b) => ({ from: r.url, ...b })));
  const pagesNotOk = articleRecords.filter((r) => r.status !== 200).map((r) => ({ url: r.url, status: r.status }));
  const orphanList = articleRecords.filter((r) => r.orphan).map((r) => ({ url: r.url, section: r.section, publishedDate: r.publishedDate }));
  return {
    window: { from, to: endDate, days: linkDays }, sampleMax, seed,
    aggregate, perSection, controls, controlSelection: { jobs: jobPaths, site: sitePaths },
    destinationsVerified: verifier.cache.size,
    brokenLinks: allBroken, canonicalMismatchLinks: allCanonical, redirectLinks: allRedirects.slice(0, 200), redirectLinksTotal: allRedirects.length,
    samplePagesNotOk: pagesNotOk, orphans: orphanList,
    unindexedArticleLikeLinks: [...new Set(pages.flatMap((p) => p.links.filter((l) => l.cls.kind === 'article-unindexed').map((l) => l.url)))].slice(0, 100),
    bodyAnchorSample: pages.flatMap((p) => p.links.filter((l) => l.zone === 'body' && l.url && ['job', 'site', 'article-same-section', 'article-other-section', 'hub'].includes(l.cls.kind)).map((l) => ({ from: p.article.key, kind: l.cls.kind, anchor: l.text.slice(0, 80), to: l.pathname }))).slice(0, 120),
    articles: articleRecords,
  };
}

// ---------------------------------------------------------------- riepilogo leggibile

function printSummary(result) {
  const lines = [];
  lines.push(`M7 dati GSC fino a ${result.m7?.dataThrough ?? 'n/d'} (richiesto ${result.params.windowTo})`);
  if (result.m7?.perSection) {
    lines.push('sezione | click | impr | ctr | pos | art.impr | coorte | quota7g(compl.)');
    for (const [s, v] of Object.entries(result.m7.perSection)) {
      lines.push(`${s} | ${v.total.clicks} | ${v.total.impressions} | ${v.total.ctr ?? '-'} | ${v.total.position ?? '-'} | ${v.articlesWithImpressionsInWindow} | ${v.newArticlesCohort.articles} | ${v.newArticlesCohort.share ?? '-'} (${v.newArticlesCohort.shareAmongComplete ?? '-'})`);
    }
  }
  if (result.m8?.perSection) {
    lines.push('M8 sezione | campione | link/art | cross | job | sito | kw% | rotti | orfani');
    for (const [s, v] of Object.entries(result.m8.perSection)) {
      lines.push(`${s} | ${v.sampled}/${v.publishedInWindow} | ${v.avgInternalLinksPerArticle} | ${v.articlesWith.crossSectionArticle} | ${v.articlesWith.jobLink} | ${v.articlesWith.sitePageLink} | ${v.anchors.shareWithSharedKeyword} | ${v.brokenLinks} | ${v.orphans}`);
    }
  }
  process.stderr.write(`${lines.join('\n')}\n`);
}

// ---------------------------------------------------------------- main

export async function run(args) {
  const concurrency = Math.min(MAX_CONCURRENCY, Math.max(1, Number(args.concurrency) || MAX_CONCURRENCY));
  const endDate = typeof args.end === 'string' ? args.end : addDays(zurichDate(new Date()), -1);
  const days = Number(args.days) || 28;
  const windowFrom = addDays(endDate, -(days - 1));
  const pubFrom = typeof args['pub-from'] === 'string' ? args['pub-from'] : addDays(endDate, -28);
  const pubTo = typeof args['pub-to'] === 'string' ? args['pub-to'] : addDays(endDate, -7);
  const linkDays = Number(args['link-days']) || 14;
  const sampleMax = Number(args['sample-max']) || 30;
  const seed = typeof args.seed === 'string' ? args.seed : 'f6-baseline-1';
  const allSections = Object.keys(ARTICLE_SECTION_CORE_ALL);
  const sections = typeof args.sections === 'string' ? args.sections.split(',').filter((s) => allSections.includes(s)) : allSections;

  const api = await readPublishedApi();
  const { articles: registry, skipped } = buildArticleRegistry(api);
  const lookups = buildLookups(registry);
  const result = {
    schema: 'seo-link-baseline/1',
    generatedAt: new Date().toISOString(),
    params: { endDate, windowFrom, windowTo: endDate, pubFrom, pubTo, linkDays, sampleMax, seed, concurrency, sections: sections.length },
    corpus: { manifestCommit: api['manifest.json'].commit, articles: registry.length, skippedRecords: skipped.length },
    notes: [
      'GSC pubblica i dati con 2-3 giorni di ritardo: i giorni oltre dataThrough sono null, non zero.',
      'Le date GSC sono in fuso Pacific; le date di pubblicazione sono in Europe/Zurich.',
      'La posizione è la media pesata per impression delle righe (page,date).',
      'M8 legge l\'HTML servito (prerender) della pagina IT: non esegue JavaScript, quindi non vede link inseriti a runtime.',
      'Gli orfani sono un limite superiore: gli ingressi si cercano solo nel campione, negli hub di sezione (root, /tutti/ e prime pagine) e nelle 6 pagine di controllo.',
    ],
  };
  if (!args['skip-m7']) {
    try {
      result.m7 = await collectM7({ registry, lookups, sections, windowFrom, windowTo: endDate, pubFrom, pubTo, topQueryCount: Number(args['top-queries']) || 20, onlyAliases: typeof args.aliases === 'string' ? args.aliases.split(',') : null });
    } catch (error) {
      result.m7 = { error: String(error.message || error), perSection: null, topPages: [] };
    }
  }
  if (!args['skip-m8']) {
    const topPages = result.m7?.topPages || [];
    result.m8 = await collectM8({
      registry, lookups, sections, endDate, linkDays, sampleMax, seed, concurrency,
      hubPages: Number(args['hub-pages']) || 4, topPages,
      controlOverrides: { jobs: typeof args['control-jobs'] === 'string' ? args['control-jobs'].split(',') : null, site: typeof args['control-site'] === 'string' ? args['control-site'].split(',') : null },
    });
  }
  if (result.m7) delete result.m7.topPages;
  return result;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Uso: node scripts/ci/measure-seo-link-baseline.mjs [--end YYYY-MM-DD] [--days 28] [--pub-from D --pub-to D] [--link-days 14] [--sample-max 30] [--seed S] [--sections a,b] [--skip-m7] [--skip-m8] [--concurrency 8] [--output file.json]');
    process.exit(0);
  }
  run(args).then((result) => {
    const json = `${JSON.stringify(result, null, 2)}\n`;
    if (typeof args.output === 'string') fs.writeFileSync(args.output, json); else process.stdout.write(json);
    printSummary(result);
  }).catch((error) => {
    process.stderr.write(`measure-seo-link-baseline: ${error.message || error}\n`);
    process.exit(1);
  });
}
