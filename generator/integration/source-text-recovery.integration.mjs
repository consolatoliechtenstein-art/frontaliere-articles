import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';

import {
  MIN_USEFUL_SOURCE_CHARS,
  extractArticleTextRecovering,
  extractFeedText,
  normalizeSourceTitle,
  normalizeSourceUrl,
  isFeedDocument,
  verifySourceIdentity,
  jsonLdText,
  metaAndParagraphsText,
  referenceOf,
  readXmlRootTag,
  sourceUrlPathIdentity,
} from '../scripts/lib/source-text-recovery.mjs';

const CREATE_ARTICLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../scripts/create-article.mjs');

const PAGE_URL = 'https://www.example.ch/news/credito-strada-cantonale';
const HEADLINE = 'Credito per la strada cantonale';
const REF = { sourceUrl: PAGE_URL, headline: HEADLINE };

const NAV12 = '<main><ul>' + Array.from({ length: 12 }, (_, i) => `<li><a href="/s${i}">Sezione ${i}</a></li>`).join('') + '</ul></main>';

const FACT = 'Il consiglio comunale ha approvato un credito di 120 000 franchi per il risanamento della strada cantonale, con lavori previsti da marzo a giugno. ';

test('pagina con <main> di sola navigazione: recupera dal JSON-LD e da meta+paragrafi', () => {
  const nav = '<ul>' + Array.from({ length: 12 }, (_, i) => `<li><a href="/s${i}">Sezione ${i}</a></li>`).join('') + '</ul>';
  const html = `<html><head><meta property="og:title" content="Credito per la strada cantonale">`
    + `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', url: PAGE_URL, description: (FACT + FACT.replace('120 000', '80 000') + FACT.replace('strada', 'piazza')).trim() })}</script></head>`
    + `<body><main>${nav}</main></body></html>`;
  const result = extractArticleTextRecovering(html, REF);
  assert.equal(result.recovered, true);
  assert.equal(result.usable, true);
  assert.ok(result.text.length >= MIN_USEFUL_SOURCE_CHARS, `len ${result.text.length}`);
  assert.doesNotMatch(result.text, /Sezione 3/);
});

test('feed atom: i campi content/summary valgono piu\' dei 0 caratteri dell\'estrattore HTML', () => {
  const entry = (n) => `<entry><title>Voce ${n}</title><link href="${PAGE_URL}"/><summary type="html">&lt;p&gt;${FACT}&lt;/p&gt;</summary>`
    + `<content type="html"><![CDATA[<p>${FACT}</p><p>${FACT}</p>]]></content></entry>`;
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entry(1)}</feed>`;
  assert.ok(extractFeedText(atom, REF).length > 200);
  const result = extractArticleTextRecovering(atom, REF);
  assert.equal(result.method, 'recovered:feed-fields');
  assert.equal(result.usable, true);
});

test('una pagina davvero vuota resta inutilizzabile e non inventa testo', () => {
  const html = '<html><body><main><nav><a href="/">Home</a></nav></main></body></html>';
  const result = extractArticleTextRecovering(html, REF);
  assert.equal(result.usable, false);
  assert.ok(result.text.length < MIN_USEFUL_SOURCE_CHARS);
  assert.equal(extractFeedText('<html><p>niente feed</p></html>', REF), '');
});

test('una pagina gia\' sufficiente non passa dal recupero', () => {
  const paragraph = `<p>${FACT}</p>`.repeat(4);
  const result = extractArticleTextRecovering(`<html><head><link rel="canonical" href="${PAGE_URL}"></head><body><article>${paragraph}</article></body></html>`, REF);
  assert.equal(result.recovered, false);
  assert.equal(result.usable, true);
});

const OTHER_FACT = 'La polizia cantonale ha chiuso il valico di confine per un incidente tra due camion, con code fino a 9 chilometri sull\'autostrada. ';
const feedOf = (entries) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join('')}</feed>`;
const atomEntry = ({ title, href, id, body }) => `<entry><title>${title}</title>${href ? `<link rel="alternate" href="${href}"/>` : ''}`
  + `${id ? `<id>${id}</id>` : ''}<content type="html"><![CDATA[<p>${body.repeat(3)}</p>]]></content></entry>`;

test('feed con piu\' voci: prende la sola voce dell\'URL, mai le altre', () => {
  const atom = feedOf([
    atomEntry({ title: 'Incidente al valico', href: 'https://www.example.ch/news/incidente', body: OTHER_FACT }),
    atomEntry({ title: 'Altro titolo', href: `${PAGE_URL}/?utm_source=rss#x`, body: FACT }),
    atomEntry({ title: 'Terza notizia', href: 'https://www.example.ch/news/terza', body: OTHER_FACT.replace('9', '3') }),
  ]);
  const text = extractFeedText(atom, REF);
  assert.match(text, /credito di 120 000 franchi/);
  assert.doesNotMatch(text, /valico|camion/);
  const result = extractArticleTextRecovering(atom, REF);
  assert.equal(result.usable, true);
  assert.doesNotMatch(result.text, /valico|camion/);
});

test('feed RSS: corrispondenza su guid e, in mancanza di URL, sul titolo identico', () => {
  const item = (title, extra, body) => `<item><title>${title}</title>${extra}<description><![CDATA[<p>${body.repeat(3)}</p>]]></description></item>`;
  const rss = (items) => `<rss version="2.0"><channel><title>Sito</title><description>${OTHER_FACT.repeat(3)}</description>${items.join('')}</channel></rss>`;
  const byGuid = rss([item('A', '<guid>https://example.ch/x</guid>', OTHER_FACT), item('B', `<guid isPermaLink="true">${PAGE_URL}</guid>`, FACT)]);
  assert.match(extractFeedText(byGuid, REF), /credito di 120 000/);
  assert.doesNotMatch(extractFeedText(byGuid, REF), /valico/);
  const byTitle = rss([item('Incidente', '', OTHER_FACT), item('Credito per la STRADA cantonale!', '', FACT)]);
  assert.match(extractFeedText(byTitle, { headline: HEADLINE }), /credito di 120 000/);
  assert.doesNotMatch(extractFeedText(byTitle, { headline: HEADLINE }), /valico|Sito/);
});

test('feed RSS: un guid opaco (isPermaLink="false") non e\' un URL e non identifica la notizia richiesta', () => {
  // Rilievo della review: con URL richiesto `.../news/123`, un item con link a un'altra
  // notizia e `guid isPermaLink="false">123` veniva risolto sul percorso richiesto.
  const requested = 'https://www.example.ch/news/123';
  const item = (link, guid, body) => `<item><title>Altra notizia</title><link>${link}</link>${guid}<description><![CDATA[<p>${body.repeat(3)}</p>]]></description></item>`;
  const rss = (items) => `<rss version="2.0"><channel><title>Sito</title>${items.join('')}</channel></rss>`;
  const opaque = rss([item('https://www.example.ch/news/altra', '<guid isPermaLink="false">123</guid>', OTHER_FACT)]);
  assert.equal(extractFeedText(opaque, { sourceUrl: requested }), '');
  assert.equal(extractArticleTextRecovering(opaque, { sourceUrl: requested }).usable, false);
  // Anche senza l'attributo (isPermaLink e' true per default) un valore non assoluto non si risolve sull'URL richiesto.
  const bare = rss([item('https://www.example.ch/news/altra', '<guid>123</guid>', OTHER_FACT)]);
  assert.equal(extractFeedText(bare, { sourceUrl: requested }), '');
  // Un guid opaco con apici singoli o in CDATA resta opaco.
  const single = rss([item('https://www.example.ch/news/altra', "<guid isPermaLink='false'><![CDATA[123]]></guid>", OTHER_FACT)]);
  assert.equal(extractFeedText(single, { sourceUrl: requested }), '');
  // Un guid isPermaLink="false" non vale nemmeno se ha la forma di un URL uguale a quello richiesto.
  const fake = rss([item('https://www.example.ch/news/altra', `<guid isPermaLink="false">${requested}</guid>`, OTHER_FACT)]);
  assert.equal(extractFeedText(fake, { sourceUrl: requested }), '');
  // Il link effettivo prova l'identita', anche con un guid opaco sulla stessa voce.
  const real = rss([
    item('https://www.example.ch/news/altra', '<guid isPermaLink="false">1</guid>', OTHER_FACT),
    item(requested, '<guid isPermaLink="false">123</guid>', FACT),
  ]);
  const text = extractFeedText(real, { sourceUrl: requested });
  assert.match(text, /credito di 120 000/);
  assert.doesNotMatch(text, /valico/);
  // Atom: un <id> opaco (urn:, tag:) non identifica la voce.
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Altra</title><id>123</id><link rel="alternate" href="https://www.example.ch/news/altra"/><content type="html">&lt;p&gt;${OTHER_FACT.repeat(3)}&lt;/p&gt;</content></entry></feed>`;
  assert.equal(extractFeedText(atom, { sourceUrl: requested }), '');
});

test('feed senza voce corrispondente, con due voci ambigue o senza riferimento: rifiutato', () => {
  const none = feedOf([
    atomEntry({ title: 'Uno', href: 'https://www.example.ch/news/uno', body: FACT }),
    atomEntry({ title: 'Due', href: 'https://www.example.ch/news/due', body: OTHER_FACT }),
  ]);
  assert.equal(extractFeedText(none, REF), '');
  const urlTwice = feedOf([
    atomEntry({ title: 'Uno', href: PAGE_URL, body: FACT }),
    atomEntry({ title: 'Due', id: `${PAGE_URL}/`, body: OTHER_FACT }),
  ]);
  assert.equal(extractFeedText(urlTwice, REF), '');
  const titleTwice = feedOf([
    atomEntry({ title: HEADLINE, body: FACT }),
    atomEntry({ title: HEADLINE.toUpperCase(), body: OTHER_FACT }),
  ]);
  assert.equal(extractFeedText(titleTwice, { headline: HEADLINE }), '');
  assert.equal(extractFeedText(urlTwice), '');
  const result = extractArticleTextRecovering(urlTwice, REF);
  assert.equal(result.usable, false);
  assert.ok(result.text.length < MIN_USEFUL_SOURCE_CHARS);
});

const ldPage = (ld, extraBody = '') => `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body>${NAV12}${extraBody}</body></html>`;
const ARTICLE_LD = (extra = {}) => ({ '@type': 'NewsArticle', headline: HEADLINE, description: (FACT + FACT.replace('120', '90') + FACT.replace('marzo', 'aprile')).trim(), ...extra });

test('JSON-LD: Organization e WebSite piu\' lunghi dell\'articolo non vincono', () => {
  const long = OTHER_FACT.repeat(12);
  const html = ldPage({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', name: 'Gazzetta', description: long, url: PAGE_URL },
    { '@type': 'WebSite', url: PAGE_URL, description: long },
    ARTICLE_LD({ url: PAGE_URL }),
  ] });
  const result = extractArticleTextRecovering(html, REF);
  assert.equal(result.method, 'recovered:jsonld-description');
  assert.doesNotMatch(result.text, /valico|camion/);
  assert.match(result.text, /credito di 120 000/);
});

test('JSON-LD: tipi array, sottotipi e @graph; riferimento via @id o mainEntityOfPage', () => {
  for (const node of [
    ARTICLE_LD({ '@type': ['Thing', 'ReportageNewsArticle'], headline: 'altro', '@id': `${PAGE_URL}#article` .replace('#article', '') }),
    ARTICLE_LD({ '@type': 'BlogPosting', headline: 'altro', mainEntityOfPage: { '@type': 'WebPage', '@id': PAGE_URL } }),
    ARTICLE_LD({ '@type': 'https://schema.org/NewsArticle', headline: 'altro', mainEntityOfPage: PAGE_URL }),
    ARTICLE_LD({ '@type': 'NewsArticle', url: PAGE_URL }),
  ]) {
    const result = extractArticleTextRecovering(ldPage({ '@graph': [node] }), REF);
    assert.equal(result.method, 'recovered:jsonld-description', JSON.stringify(node['@type']));
    assert.equal(result.usable, true);
  }
});

test('JSON-LD: senza corrispondenza, di altro tipo o ambiguo e\' rifiutato', () => {
  const other = ARTICLE_LD({ headline: 'Incidente al valico', url: 'https://www.example.ch/news/incidente', description: OTHER_FACT.repeat(4) });
  const cases = [
    ldPage(other),
    ldPage({ '@type': 'Organization', name: HEADLINE, headline: HEADLINE, url: PAGE_URL, description: FACT.repeat(4) }),
  ];
  for (const html of cases) {
    const result = extractArticleTextRecovering(html, REF);
    assert.equal(result.usable, false);
    assert.ok(!/recovered:jsonld/.test(result.method || ''), result.method);
  }
  // Senza riferimento della notizia non c'e' prova: rifiutato anche un nodo valido.
  assert.equal(extractArticleTextRecovering(ldPage(ARTICLE_LD({ url: PAGE_URL }))).usable, false);
  // Due nodi verificati della stessa pagina: vale il piu' lungo (regola 4), non c'e' ambiguita'.
  const twoValid = extractArticleTextRecovering(ldPage({ '@graph': [ARTICLE_LD({ url: PAGE_URL }), ARTICLE_LD({ url: PAGE_URL, description: OTHER_FACT.repeat(6) })] }), REF);
  assert.equal(twoValid.usable, true);
  assert.match(twoValid.text, /valico/);
  // Lo stesso nodo ripetuto non e' ambiguita'.
  assert.equal(extractArticleTextRecovering(ldPage({ '@graph': [ARTICLE_LD({ url: PAGE_URL }), ARTICLE_LD({ url: PAGE_URL })] }), REF).usable, true);
});

const para = (text) => `<p>${text}</p>`;

// Il terzo ripiego e' provato direttamente: dove l'estrattore principale vede
// gia' tutta la pagina, un ripiego piu' corto non puo' mai vincere, quindi
// l'esito end-to-end non distingue il testo estraneo da quello giusto.
const thirdFallback = (html) => metaAndParagraphsText(new JSDOM(html).window.document, referenceOf(REF));

test('meta + paragrafi: teaser e articolo correlato nella stessa pagina non entrano nel testo', () => {
  const html = `<html><head><link rel="canonical" href="${PAGE_URL}"><meta property="og:title" content="${HEADLINE}"></head><body>`
    + `${NAV12}<div itemprop="articleBody">${para(FACT)}${para(FACT.replace('120', '70'))}`
    + `<div class="related-posts">${para(OTHER_FACT)}</div>`
    + `<article><h2>Incidente al valico</h2>${para(OTHER_FACT)}</article></div>`
    + `<div class="teaser-list">${para(OTHER_FACT)}</div></body></html>`;
  const text = thirdFallback(html);
  assert.match(text, /credito di 120 000/);
  assert.match(text, /credito di 70 000/);
  assert.doesNotMatch(text, /valico|camion|Sezione/);
});

test('meta + paragrafi: articolo unico con correlati interni (article, aside, classi related)', () => {
  const html = `<html><body><article><h1>${HEADLINE}</h1>${para(FACT)}`
    + `<aside>${para(OTHER_FACT)}</aside><section class="articoli-correlati">${para(OTHER_FACT)}</section>`
    + `<article class="card">${para(OTHER_FACT)}</article><div class="comments">${para(OTHER_FACT)}</div></article></body></html>`;
  const text = thirdFallback(html);
  assert.match(text, /credito di 120 000/);
  assert.doesNotMatch(text, /valico|camion/);
});

test('meta + paragrafi: titolo e descrizione della pagina valgono se la pagina e\' la notizia richiesta', () => {
  const page = (url) => `<html><head><link rel="canonical" href="${url}"><meta property="og:description" content="DESCRIZIONE-PAGINA"></head>`
    + `<body><article>${para(FACT)}</article></body></html>`;
  assert.match(thirdFallback(page(PAGE_URL)), /DESCRIZIONE-PAGINA/);
  assert.match(thirdFallback(page(PAGE_URL)), /credito/);
});

test('meta + paragrafi: un canonical o og:url diverso rifiuta tutto, anche a titolo uguale e con un solo article', () => {
  const page = (head, body = `<article><h1>${HEADLINE}</h1>${para(FACT)}</article>`) => `<html><head>${head}</head><body>${body}</body></html>`;
  const other = 'https://www.example.ch/news/altra';
  assert.equal(thirdFallback(page(`<link rel="canonical" href="${other}"><meta property="og:title" content="${HEADLINE}">`)), '');
  assert.equal(thirdFallback(page(`<meta property="og:url" content="${other}"><meta property="og:title" content="${HEADLINE}">`)), '');
  assert.equal(thirdFallback(page(`<link rel="canonical" href="${other}">`, `<div itemprop="articleBody">${para(FACT)}</div>`)), '');
  assert.equal(thirdFallback(page(`<link rel="canonical" href="${other}">`, `<main>${para(FACT)}</main>`)), '');
});

test('meta + paragrafi: senza identita\' dichiarata un solo article/articleBody/main non basta se non e\' verificato', () => {
  const unrelated = `<article><h2>Incidente al valico</h2>${para(OTHER_FACT)}</article>`;
  assert.equal(thirdFallback(`<html><body>${unrelated}</body></html>`), '');
  assert.equal(thirdFallback(`<html><body><div itemprop="articleBody">${para(OTHER_FACT)}</div></body></html>`), '');
  assert.equal(thirdFallback(`<html><body><main>${para(OTHER_FACT)}</main></body></html>`), '');
  // Verificato dal titolo (nessun URL dichiarato).
  assert.match(thirdFallback(`<html><head><meta property="og:title" content="${HEADLINE}"></head><body><main>${para(FACT)}</main></body></html>`), /credito/);
  assert.match(thirdFallback(`<html><body><h1>${HEADLINE}</h1><div itemprop="articleBody">${para(FACT)}</div></body></html>`), /credito/);
});

test('redirect: la radice del sito o un percorso genitore non sono l\'identita\' della notizia', () => {
  const urlsOf = (finalUrl) => [...referenceOf({ sourceUrl: PAGE_URL, finalUrl, headline: HEADLINE }).urls];
  assert.deepEqual(urlsOf('https://www.example.ch/'), ['example.ch/news/credito-strada-cantonale']);
  assert.deepEqual(urlsOf('https://www.example.ch'), ['example.ch/news/credito-strada-cantonale']);
  assert.deepEqual(urlsOf('https://www.example.ch/news/?utm_source=x'), ['example.ch/news/credito-strada-cantonale']);
  // Un redirect altrove non si autocertifica: l'URL finale non entra fra quelli attesi senza prova indipendente.
  assert.equal(urlsOf('https://www.example.ch/news/credito-nuovo-slug').length, 1);
  // Redirect alla home con un solo articolo: home con canonical proprio o senza identita'.
  const ref = { sourceUrl: PAGE_URL, finalUrl: 'https://www.example.ch/', headline: HEADLINE };
  const home = (head) => `<html><head>${head}</head><body><article><h2>Notizia del giorno</h2>${para(OTHER_FACT)}</article></body></html>`;
  const run = (html) => metaAndParagraphsText(new JSDOM(html).window.document, referenceOf(ref));
  assert.equal(run(home('<link rel="canonical" href="https://www.example.ch/">')), '');
  assert.equal(run(home('')), '');
  // Un canonical diverso da richiesta e finale: rifiutato.
  const redirected = { ...ref, finalUrl: 'https://www.example.ch/news/credito-nuovo-slug' };
  const page = (canonical) => `<html><head><link rel="canonical" href="${canonical}"></head><body><article>${para(FACT)}</article></body></html>`;
  assert.equal(metaAndParagraphsText(new JSDOM(page('https://www.example.ch/news/terza')).window.document, referenceOf(redirected)), '');
  // Il canonical che punta al proprio URL finale non prova la notizia richiesta: serve il titolo.
  assert.equal(metaAndParagraphsText(new JSDOM(page('https://www.example.ch/news/credito-nuovo-slug')).window.document, referenceOf(redirected)), '');
  const titled = `<html><head><link rel="canonical" href="https://www.example.ch/news/credito-nuovo-slug"><meta property="og:title" content="${HEADLINE}"></head><body><article>${para(FACT)}</article></body></html>`;
  assert.match(metaAndParagraphsText(new JSDOM(titled).window.document, referenceOf(redirected)), /credito/);
});

test('JSON-LD: il conflitto di pagina (canonical/og:url di un\'altra notizia) vale anche per un nodo con l\'URL richiesto', () => {
  const ref = referenceOf(REF);
  const other = 'https://www.example.ch/news/altra';
  const onPage = (head, node) => new JSDOM(`<html><head>${head}<script type="application/ld+json">${JSON.stringify(node)}</script></head><body>${NAV12}</body></html>`).window.document;
  // Il nodo dichiara l'URL richiesto, ma la pagina dichiara un'altra notizia: non e' la fonte.
  assert.equal(jsonLdText(onPage(`<link rel="canonical" href="${other}">`, ARTICLE_LD({ url: PAGE_URL })), ref), '');
  assert.equal(jsonLdText(onPage(`<meta property="og:url" content="${other}">`, ARTICLE_LD({ url: PAGE_URL })), ref), '');
  assert.equal(jsonLdText(onPage(`<link rel="canonical" href="${other}">`, ARTICLE_LD({ mainEntityOfPage: PAGE_URL })), ref), '');
  // Senza conflitto di pagina, o con canonical e og:url coerenti, lo stesso nodo vale.
  assert.match(jsonLdText(onPage('', ARTICLE_LD({ url: PAGE_URL })), ref), /credito/);
  assert.match(jsonLdText(onPage(`<link rel="canonical" href="${PAGE_URL}"><meta property="og:url" content="${PAGE_URL}">`, ARTICLE_LD({ url: PAGE_URL })), ref), /credito/);
});

test('redirect: una data compatta nel percorso (`20261206`) non e\' un id: un\'altra notizia dello stesso giorno non e\' promossa', () => {
  const proven = (requested, finalUrl) => referenceOf({ sourceUrl: requested, headline: HEADLINE, finalUrl }).finalProven;
  const day = 'https://www.example.ch/news/20261206/';
  // Le notizie del giorno condividono la data: `/20261206/a` -> `/20261206/altra-notizia` non conserva niente.
  assert.equal(proven(`${day}credito`, `${day}altra-notizia-del-giorno`), false);
  assert.deepEqual(sourceUrlPathIdentity(normalizeSourceUrl(`${day}credito`)).ids, []);
  // Un id vero di 5+ cifre che non e' una data resta una prova; anche accanto alla data.
  assert.equal(proven(`${day}48213-credito`, `${day}48213-nuovo-titolo`), true);
  assert.deepEqual(sourceUrlPathIdentity(normalizeSourceUrl(`${day}48213-credito`)).ids, ['48213']);
  // Un numero di 8 cifre che NON e' una data valida (mese 13) resta un id.
  assert.deepEqual(sourceUrlPathIdentity(normalizeSourceUrl('https://www.example.ch/news/20261306')).ids, ['20261306']);
});

test('redirect: un parametro di query identificante che cambia non promuove l\'URL finale (`?id=7` -> `?id=8`)', () => {
  const requested = 'https://www.example.ch/news/credito-strada-cantonale?id=7';
  const proven = (finalUrl) => referenceOf({ sourceUrl: requested, headline: HEADLINE, finalUrl }).finalProven;
  assert.equal(proven('https://www.example.ch/news/credito-strada-cantonale?id=8'), false);
  assert.equal(proven('https://www.example.ch/news/credito-strada-cantonale?id=7'), false, 'stessa notizia = nessun redirect, quindi nessuna promozione');
  // Il tracking non e' identita': il redirect che lo aggiunge o lo toglie resta la stessa notizia.
  assert.equal(proven('https://www.example.ch/news/credito-strada-cantonale/?id=7&utm_source=x'), false);
  // Un percorso che conserva lo slug e non dichiara lo stesso parametro con un altro valore e' ancora provato.
  assert.equal(proven('https://www.example.ch/it/news/credito-strada-cantonale'), true);
  assert.equal(proven('https://www.example.ch/it/news/credito-strada-cantonale?lang=it'), true);
  assert.equal(proven('https://www.example.ch/it/news/credito-strada-cantonale?id=8'), false);
});

test('JSON-LD: url, mainEntityOfPage e @id come ARRAY si verificano uno per uno (un URL discordante rifiuta anche a titolo uguale)', () => {
  const ref = referenceOf(REF);
  const other = 'https://www.example.ch/news/altra';
  const doc = (node) => new JSDOM(ldPage(node)).window.document;
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: [PAGE_URL, other] })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: [other, PAGE_URL] })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: [PAGE_URL, { '@id': other }] })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: [{ url: other }] })), ref), '');
  // Un array di soli URL coincidenti (anche con ripetizioni) vale come uno solo.
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: [PAGE_URL, PAGE_URL] })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: [{ '@id': PAGE_URL }] })), ref), /credito/);
});

test('redirect: l\'ordine dei valori ripetuti di un parametro e\' identita\' (`?id=1&id=2` != `?id=2&id=1`)', () => {
  const requested = 'https://www.example.ch/news/credito-strada-cantonale?id=1&id=2';
  const proven = (finalUrl) => referenceOf({ sourceUrl: requested, headline: HEADLINE, finalUrl }).finalProven;
  assert.equal(proven('https://www.example.ch/it/news/credito-strada-cantonale?id=2&id=1'), false);
  assert.equal(proven('https://www.example.ch/it/news/credito-strada-cantonale?id=1&id=2'), true);
});

test('primario non filtrato (naive-fallback): se la pagina offre un testo filtrato vince quello, senza la navigazione', () => {
  const junk = 'Menu Home Accedi Abbonati Newsletter Meteo Sport Cultura Economia Politica Cronaca '.repeat(8);
  const html = `<html><head><link rel="canonical" href="${PAGE_URL}"><script type="application/ld+json">${JSON.stringify(ARTICLE_LD({ url: PAGE_URL }))}</script></head><body><div>${junk}</div></body></html>`;
  const result = extractArticleTextRecovering(html, REF);
  assert.equal(result.usable, true);
  assert.equal(result.method, 'recovered:jsonld-description');
  assert.doesNotMatch(result.text, /Accedi|Newsletter|Menu Home/u);
  assert.match(result.text, /credito di 120 000/u);
  // Senza un testo filtrato il primario resta com'era (e l'identita' verificata): nessun testo in meno.
  const noLd = `<html><head><link rel="canonical" href="${PAGE_URL}"></head><body><div>${junk}</div></body></html>`;
  const plain = extractArticleTextRecovering(noLd, REF);
  assert.equal(plain.usable, true);
  assert.equal(plain.recovered, false);
});

test('JSON-LD: un URL dichiarato che non combacia rifiuta anche a titolo uguale; titolo solo senza URL', () => {
  const doc = (node) => new JSDOM(ldPage(node)).window.document;
  const ref = referenceOf(REF);
  const other = 'https://www.example.ch/news/altra';
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: other })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ '@id': other })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: { '@id': other } })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: other })), ref), '');
  // Regola 3 (funzione unica): un nodo che non dichiara alcun URL vale per la headline uguale
  // (anche con `@id` a frammento di un'altra entita'); con una headline diversa no.
  assert.match(jsonLdText(doc(ARTICLE_LD()), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ '@id': 'https://www.example.ch/#article' })), ref), /credito/);
  assert.equal(jsonLdText(doc(ARTICLE_LD({ headline: 'Altra notizia' })), ref), '');
  // Senza un URL richiesto noto vale lo stesso solo il titolo.
  const titleOnly = referenceOf({ headline: HEADLINE });
  assert.match(jsonLdText(doc(ARTICLE_LD()), titleOnly), /credito/);
  // `@id` con frammento nomina un'entita': non e' un URL di pagina dichiarato e non fa rifiutare se l'URL combacia.
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, '@id': 'https://www.example.ch/#article' })), ref), /credito/);
});

test('meta + paragrafi: due articoli senza titolo corrispondente, articleBody doppio o pagina senza radice: nessun paragrafo', () => {
  const two = `<html><body><article><h2>Uno</h2>${para(OTHER_FACT)}</article><article><h2>Due</h2>${para(FACT)}</article></body></html>`;
  assert.equal(thirdFallback(two), '');
  const bodies = `<html><body><div itemprop="articleBody">${para(FACT)}</div><div itemprop="articleBody">${para(OTHER_FACT)}</div></body></html>`;
  assert.equal(thirdFallback(bodies), '');
  const noRoot = `<html><body><div>${para(OTHER_FACT)}${para(FACT)}</div></body></html>`;
  assert.equal(thirdFallback(noRoot), '');
  const manyMain = `<html><body><main>${para(OTHER_FACT)}</main><main>${para(FACT)}</main></body></html>`;
  assert.equal(thirdFallback(manyMain), '');
  const picked = `<html><body><article><h2>Uno</h2>${para(OTHER_FACT)}</article><article><h2>${HEADLINE}</h2>${para(FACT)}</article></body></html>`;
  const text = thirdFallback(picked);
  assert.match(text, /credito di 120 000/);
  assert.doesNotMatch(text, /valico/);
  // Senza identita' della notizia non si estrae nulla.
  assert.equal(metaAndParagraphsText(new JSDOM(picked).window.document, referenceOf({})), '');
});

test('una pagina che cita "<rss" non e\' trattata come feed', () => {
  const html = `<html><body><article><p>${FACT.repeat(4)} Il formato &lt;rss&gt; non c'entra.</p></article><!-- <rss version="2.0"> --></body></html>`;
  assert.equal(extractArticleTextRecovering(html, REF).recovered, false);
  assert.equal(extractArticleTextRecovering(html, REF).usable, true);
});

test('normalizzazione di URL e titoli', () => {
  assert.equal(normalizeSourceUrl('HTTP://WWW.Example.ch/a/b/?utm_source=x&b=2&a=1#frag'), 'example.ch/a/b?a=1&b=2');
  assert.equal(normalizeSourceUrl('/a/b', 'https://example.ch/x'), 'example.ch/a/b');
  assert.equal(normalizeSourceUrl('javascript:alert(1)'), '');
  assert.equal(normalizeSourceTitle('  Città: «Più» posti! '), 'citta piu posti');
});

const FEED_BODY = (n = 3) => FACT.repeat(n);

test('feed riconosciuti per radice e namespace con qualunque prefisso, doctype, BOM, commenti e PI', () => {
  const atomNs = 'http://www.w3.org/2005/Atom';
  const prefixedAtom = `﻿<?xml version="1.0"?><!-- generato --><?xml-stylesheet href="s.xsl"?><!DOCTYPE feed [<!ENTITY x "y">]>`
    + `<a:feed xmlns:a="${atomNs}"><a:entry><a:title>Altro</a:title><a:link rel="alternate" href="https://www.example.ch/news/altra"/><a:content type="html"><![CDATA[<p>${OTHER_FACT.repeat(3)}</p>]]></a:content></a:entry>`
    + `<a:entry><a:title>${HEADLINE}</a:title><a:link rel="alternate" href="${PAGE_URL}"/><a:summary><![CDATA[<p>${FEED_BODY()}</p>]]></a:summary></a:entry></a:feed>`;
  assert.equal(isFeedDocument(prefixedAtom), true);
  const text = extractFeedText(prefixedAtom, REF);
  assert.match(text, /credito di 120 000/);
  assert.doesNotMatch(text, /valico/);

  const rss = `<?xml version="1.0"?><!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd">`
    + `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>`
    + `<rss:item xmlns:rss="x"><rss:title>Altro</rss:title><rss:guid>https://www.example.ch/news/altra</rss:guid><rss:description>${OTHER_FACT.repeat(3)}</rss:description></rss:item>`
    + `<item><title>Uno</title><link>${PAGE_URL}</link><content:encoded><![CDATA[<p>${FEED_BODY()}</p>]]></content:encoded></item></channel></rss>`;
  assert.equal(isFeedDocument(rss), true);
  const rssText = extractFeedText(rss, REF);
  assert.match(rssText, /credito di 120 000/);
  assert.doesNotMatch(rssText, /valico/);

  const rdf = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">`
    + `<item rdf:about="https://www.example.ch/news/altra"><title>Altro</title><description>${OTHER_FACT.repeat(3)}</description></item>`
    + `<item rdf:about="${PAGE_URL}"><title>Uno</title><description>${FEED_BODY()}</description></item></rdf:RDF>`;
  assert.equal(isFeedDocument(rdf), true);
  const rdfText = extractFeedText(rdf, REF);
  assert.match(rdfText, /credito di 120 000/);
  assert.doesNotMatch(rdfText, /valico/);
  assert.equal(extractArticleTextRecovering(rdf, REF).usable, true);
});

test('feed riconosciuto ma non interpretabile e\' rifiutato, senza ripiego sul testo intero', () => {
  const noEntries = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${FACT.repeat(5)}</title></feed>`;
  const result = extractArticleTextRecovering(noEntries, REF);
  assert.equal(result.method, 'feed-rejected');
  assert.equal(result.usable, false);
  assert.equal(result.text, '');
  // Radice con namespace sbagliato: non e' Atom.
  assert.equal(isFeedDocument('<feed xmlns="http://example.org/altro"><entry/></feed>'), false);
  assert.equal(isFeedDocument('<a:feed xmlns:b="http://www.w3.org/2005/Atom"></a:feed>'), false);
});

test('pagine HTML/XHTML con doctype o che citano un feed non sono feed', () => {
  const xhtml = `<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">`
    + `<html xmlns="http://www.w3.org/1999/xhtml"><body><article><p>${FACT.repeat(4)} Il feed e' &lt;rss&gt; e <feed xmlns="http://www.w3.org/2005/Atom"></feed>.</p></article></body></html>`;
  assert.equal(isFeedDocument(xhtml), false);
  assert.equal(isFeedDocument('<!DOCTYPE html><html><body><rss version="2.0"></rss></body></html>'), false);
  const result = extractArticleTextRecovering(xhtml, REF);
  assert.notEqual(result.method, 'feed-rejected');
  assert.equal(result.usable, true);
});

test('feed: il titolo identico vale solo per una voce senza URL dichiarato', () => {
  const declared = feedOf([atomEntry({ title: HEADLINE, href: 'https://www.example.ch/news/altra', body: FACT })]);
  assert.equal(extractFeedText(declared, REF), '');
  assert.equal(extractFeedText(declared, { headline: HEADLINE }), '');
  const undeclared = feedOf([
    atomEntry({ title: HEADLINE, body: FACT }),
    atomEntry({ title: HEADLINE, href: 'https://www.example.ch/news/altra', body: OTHER_FACT }),
  ]);
  assert.match(extractFeedText(undeclared, { headline: HEADLINE }), /credito di 120 000/);
  assert.doesNotMatch(extractFeedText(undeclared, { headline: HEADLINE }), /valico/);
});

test('create-article scarta prima della bozza senza ricordare l\'URL nel tracker 48 h', () => {
  const source = fs.readFileSync(CREATE_ARTICLE, 'utf8');
  assert.match(source, /extractArticleTextRecovering\(isolation\.html/);
  assert.match(source, /sourceUrl: absoluteUrl,\n\s+(?:\/\/[^\n]*\n\s+)?finalUrl: res\.url,\n\s+headline: sourceContext\?\.headline,/);
  const guard = source.indexOf('error.sourceUnusable = true');
  assert.ok(guard > 0, 'manca l\'esito dichiarato sourceUnusable');
  const draft = source.indexOf('let data = pendingTranslationDraft');
  const fetchCall = source.indexOf('const pageContent = await fetchPageContent(url, sourceContext);');
  assert.ok(fetchCall > 0 && guard > fetchCall && guard < draft, 'lo scarto deve stare tra fetch e bozza');
  // Il tracker si alimenta solo da topicGateAbort: lo scarto non lo imposta.
  const block = source.slice(fetchCall, draft);
  const sourceUnusableBlock = block.slice(block.indexOf('sourceUnusable') - 600, block.indexOf('sourceUnusable') + 900);
  assert.doesNotMatch(sourceUnusableBlock, /topicGateAbort\s*=\s*true/);
  const catchBlock = source.slice(source.indexOf('const isTopicGateAbort = e.topicGateAbort'));
  assert.match(catchBlock.slice(0, 600), /_recordTopicGateAbortedUrl/);
  assert.match(catchBlock.slice(0, 600), /isTopicGateAbort &&/);
});

test('normalizzazione: porta non di default e query codificata non fanno collassare URL distinti', () => {
  assert.notEqual(normalizeSourceUrl('https://www.example.ch:8443/n/a'), normalizeSourceUrl('https://www.example.ch/n/a'));
  assert.equal(normalizeSourceUrl('https://example.ch:8443/n/a'), 'example.ch:8443/n/a');
  // La porta di default non cambia la chiave.
  assert.equal(normalizeSourceUrl('https://example.ch:443/n/a'), normalizeSourceUrl('https://example.ch/n/a'));
  assert.equal(normalizeSourceUrl('http://example.ch:80/n/a'), normalizeSourceUrl('https://www.example.ch/n/a'));
  // `a=x%26b%3Dy` (un solo parametro) e `a=x&b=y` (due parametri) sono URL diversi.
  assert.notEqual(normalizeSourceUrl('https://example.ch/n?a=x%26b%3Dy'), normalizeSourceUrl('https://example.ch/n?a=x&b=y'));
  // Ordine dei parametri e tracciamento restano ignorati.
  assert.equal(normalizeSourceUrl('https://example.ch/n?b=2&a=1&utm_source=x'), normalizeSourceUrl('https://example.ch/n?a=1&b=2'));
  // Un parametro con lo stesso nome e valori diversi resta distinto, in ordine stabile.
  // `id=1&id=2` e `id=2&id=1` non sono lo stesso URL (rilievo 3): l'ordine dei valori di una chiave e' conservato.
  assert.notEqual(normalizeSourceUrl('https://example.ch/n?a=2&a=1'), normalizeSourceUrl('https://example.ch/n?a=1&a=2'));
  assert.equal(normalizeSourceUrl('https://example.ch/n?a=2&b=1&a=1'), normalizeSourceUrl('https://example.ch/n?b=1&a=2&a=1'));
  assert.notEqual(normalizeSourceUrl('https://example.ch/n?a=1'), normalizeSourceUrl('https://example.ch/n?a=2'));
  // Conseguenza sull'identita': una voce di feed su un'altra porta o con la query ambigua non e' la notizia.
  const otherPort = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>X</title><link href="https://www.example.ch:8443/news/credito-strada-cantonale"/><content type="html">&lt;p&gt;${FACT.repeat(3)}&lt;/p&gt;</content></entry></feed>`;
  assert.equal(extractFeedText(otherPort, REF), '');
  const queryRef = { sourceUrl: 'https://example.ch/n?a=x&b=y', headline: 'Altro titolo' };
  const queryFeed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Y</title><link href="https://example.ch/n?a=x%26b%3Dy"/><content type="html">&lt;p&gt;${FACT.repeat(3)}&lt;/p&gt;</content></entry></feed>`;
  assert.equal(extractFeedText(queryFeed, queryRef), '');
});

test('meta + paragrafi: cookie, banner e advertising dentro la radice non portano la fonte oltre la soglia', () => {
  const noise = 'Questo sito usa cookie per migliorare la navigazione e mostrare annunci personalizzati ai visitatori. ';
  const html = `<html><head><link rel="canonical" href="${PAGE_URL}"></head><body><article>`
    + `<h1>${HEADLINE}</h1>`
    + `<p>Il consiglio comunale ha approvato un credito per la strada cantonale.</p>`
    + `<p>I lavori sono previsti da marzo a giugno, secondo il comune interessato.</p>`
    + `<div class="cookie-notice"><p>${noise.repeat(2)}</p></div>`
    + `<div id="cookie-bar"><p>${noise.repeat(2)}</p></div>`
    + `<div class="top-banner"><p>${noise.repeat(2)}</p></div>`
    + `<div class="advert-box"><p>${noise.repeat(2)}</p></div>`
    + `<div class="adsbygoogle"><p>${noise.repeat(2)}</p></div>`
    + `<p>Accetta i cookie per continuare a leggere questo articolo senza interruzioni, grazie.</p>`
    + `<p>Leggi anche: le altre notizie della settimana dal comune e dal cantone, aggiornate.</p>`
    + `</article></body></html>`;
  const text = metaAndParagraphsText(new JSDOM(html).window.document, referenceOf(REF));
  assert.match(text, /credito per la strada cantonale/);
  assert.doesNotMatch(text, /cookie|annunci personalizzati|Leggi anche/i);
  const result = extractArticleTextRecovering(html, REF);
  assert.equal(result.usable, false, `len ${result.text.length}`);
  assert.ok(result.text.length < MIN_USEFUL_SOURCE_CHARS);
  // Il testo vero, senza rumore, resta utilizzabile.
  const clean = `<html><head><link rel="canonical" href="${PAGE_URL}"></head><body><main><nav><a href="/">Home</a></nav></main><article>`
    + `<h1>${HEADLINE}</h1><p>${FACT}</p><p>${FACT.replace('120 000', '80 000')}</p><p>${FACT.replace('strada', 'piazza')}</p></article></body></html>`;
  const kept = extractArticleTextRecovering(clean, REF);
  assert.equal(kept.usable, true, `len ${kept.text.length}`);
  assert.match(kept.text, /120 000 franchi/);
});

test('recupero: i filtri antirumore sono quelli dell\'estrattore principale, non una copia', () => {
  const recoverySource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../scripts/lib/source-text-recovery.mjs'), 'utf8');
  assert.doesNotMatch(recoverySource, /const JUNK_PATTERNS|\/cookie\\s\*polic|\[class\*="cookie" i\]/);
  assert.match(recoverySource, /import \{ isTrackingParam \} from '\.\/source-url-ledger\.mjs'/);
});

test('RDF: l\'URL in rdf:about con &amp; e\' decodificato come link e guid prima del confronto', () => {
  const url = 'https://www.example.ch/news/credito?id=7&lang=it';
  const rdf = (about) => `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">`
    + `<item rdf:about="${about}"><title>Altra voce</title><description>${FEED_BODY()}</description></item></rdf:RDF>`;
  const ref = { sourceUrl: url, headline: 'Titolo diverso dalla voce' };
  assert.ok(extractFeedText(rdf('https://www.example.ch/news/credito?id=7&amp;lang=it'), ref).length > 200);
  // Un URL davvero diverso resta rifiutato.
  assert.equal(extractFeedText(rdf('https://www.example.ch/news/credito?id=8&amp;lang=it'), ref), '');
  // Lo stesso vale per link e guid (comportamento gia' presente).
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>X</title><guid>https://www.example.ch/news/credito?id=7&amp;lang=it</guid><description>${FEED_BODY()}</description></item></channel></rss>`;
  assert.ok(extractFeedText(rss, ref).length > 200);
});

test('create-article: nessun ritorno vuoto di fetchPageContent arriva al prompt senza fonte', () => {
  const source = fs.readFileSync(CREATE_ARTICLE, 'utf8');
  const start = source.indexOf('async function fetchPageContent(');
  const end = source.indexOf('// ── Date filtering: only articles from the last 3 days');
  assert.ok(start > 0 && end > start);
  const body = source.slice(start, end);
  // Ogni `return '';` e' preceduto, nello stesso blocco, dal segno di fonte inutilizzabile.
  const emptyReturns = [...body.matchAll(/return '';/g)];
  assert.ok(emptyReturns.length >= 2, 'attesi almeno i ritorni vuoti per HTML non attendibile e pagina non scaricata');
  for (const match of emptyReturns) {
    const before = body.slice(Math.max(0, match.index - 400), match.index);
    assert.match(before, /lastSourceUnusableChars = 0;\s+lastSourceUnusableCause = '[^']+';\s+(?:\/\/[^\n]*\n\s+)*(?:console\.error\([^\n]*\);\s+)?$|lastSourceUnusableChars = 0;\s+lastSourceUnusableCause = '[^']+';\s*$/,
      `ritorno vuoto senza segno di fonte inutilizzabile: ${before.slice(-160)}`);
  }
  // Il chiamante scarta prima della bozza con la causa e senza ricordare l'URL.
  const guard = source.indexOf('error.sourceUnusable = true');
  const fetchCall = source.indexOf('const pageContent = await fetchPageContent(url, sourceContext);');
  assert.ok(guard > fetchCall);
  assert.match(source.slice(fetchCall, guard), /cause\s*\?\s*`source-unusable: \$\{cause\}`/);
});

test('feed: link/guid/id di un\'estensione non sono identita\', Atom con prefisso dichiarato si', () => {
  const body = FEED_BODY();
  const ext = (tag) => `<?xml version="1.0"?><rss version="2.0" xmlns:foo="http://example.org/ext"><channel><item><title>Altra notizia</title>`
    + `<link>https://www.example.ch/news/altra</link><${tag}>${PAGE_URL}</${tag}><description>${body}</description></item></channel></rss>`;
  for (const tag of ['foo:link', 'foo:id', 'foo:guid']) {
    assert.equal(extractFeedText(ext(tag), REF), '', tag);
  }
  // L'estensione con href non e' un link Atom.
  const extHref = `<rss version="2.0" xmlns:foo="http://example.org/ext"><channel><item><title>Altra notizia</title>`
    + `<link>https://www.example.ch/news/altra</link><foo:link href="${PAGE_URL}"/><description>${body}</description></item></channel></rss>`;
  assert.equal(extractFeedText(extHref, REF), '');
  // Un prefisso non dichiarato non e' Atom.
  const undeclared = `<rss version="2.0"><channel><item><title>Altra notizia</title><link>https://www.example.ch/news/altra</link>`
    + `<atom:id>${PAGE_URL}</atom:id><description>${body}</description></item></channel></rss>`;
  assert.equal(extractFeedText(undeclared, REF), '');
  // rss 2.0 senza prefisso: valido.
  const plain = `<rss version="2.0"><channel><item><title>X</title><link>${PAGE_URL}</link><description>${body}</description></item></channel></rss>`;
  assert.ok(extractFeedText(plain, REF).length > 200);
  // Atom con prefisso dichiarato (anche diverso da `atom`) e radice prefissata: valido.
  const prefixed = `<?xml version="1.0"?><a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:entry><a:title>X</a:title>`
    + `<a:link href="${PAGE_URL}"/><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.ok(extractFeedText(prefixed, REF).length > 200);
  const atomIdPrefixed = `<rss version="2.0" xmlns:at="http://www.w3.org/2005/Atom"><channel><item><title>Altra</title><at:id>${PAGE_URL}</at:id>`
    + `<description>${body}</description></item></channel></rss>`;
  // Un elemento Atom dentro un RSS 2.0 e' un'estensione: non e' identita' (namespace risolto sul tipo di feed).
  assert.equal(extractFeedText(atomIdPrefixed, REF), '');
  // rdf:about con prefisso dichiarato per RDF; un `about` di un'estensione non conta.
  const rdf = (attr) => `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:foo="http://example.org/ext" xmlns="http://purl.org/rss/1.0/">`
    + `<item ${attr}="${PAGE_URL}"><title>Altra voce</title><description>${body}</description></item></rdf:RDF>`;
  assert.ok(extractFeedText(rdf('rdf:about'), { sourceUrl: PAGE_URL, headline: 'Titolo diverso' }).length > 200);
  assert.equal(extractFeedText(rdf('foo:about'), { sourceUrl: PAGE_URL, headline: 'Titolo diverso' }), '');
  // Il comportamento di RV-1 resta: guid con isPermaLink="false" e guid non-URL ignorati.
  const opaque = `<rss version="2.0"><channel><item><title>Altra</title><link>https://www.example.ch/news/altra</link>`
    + `<guid isPermaLink="false">${PAGE_URL}</guid><description>${body}</description></item></channel></rss>`;
  assert.equal(extractFeedText(opaque, REF), '');
});

test('identita\': un solo URL coincidente non basta se un altro URL assoluto dichiarato punta a un\'altra notizia', () => {
  const doc = (node) => new JSDOM(ldPage(node)).window.document;
  const ref = referenceOf(REF);
  const other = 'https://www.example.ch/news/altra';
  // JSON-LD: `url` giusto, `mainEntityOfPage` (stringa, @id, url) di un'altra notizia.
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, mainEntityOfPage: other })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, mainEntityOfPage: { '@id': other } })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, mainEntityOfPage: { url: other } })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ '@id': PAGE_URL, url: other })), ref), '');
  // Tutto coerente, o `@id` con frammento della stessa pagina: accettato.
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, mainEntityOfPage: PAGE_URL })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, '@id': `${PAGE_URL}#article` })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL, '@id': 'https://www.example.ch/#article' })), ref), /credito/);
  // Review 10:20Z: un `@id` con frammento la cui pagina base e' un'altra notizia smentisce,
  // anche col titolo uguale e senza altri URL; la radice del sito (entita') no.
  assert.equal(jsonLdText(doc(ARTICLE_LD({ '@id': `${other}#article` })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ '@id': [`${other}#article`] })), ref), '');
  assert.equal(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: { '@id': `${other}#webpage` } })), ref), '');
  assert.match(jsonLdText(doc(ARTICLE_LD({ '@id': `${PAGE_URL}#article` })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ '@id': 'https://www.example.ch/#article' })), ref), /credito/);
  // Pagina: canonical giusto e og:url di un'altra notizia = mismatch.
  const page = (head) => `<html><head>${head}</head><body><article>${para(FACT)}</article></body></html>`;
  const run = (head) => metaAndParagraphsText(new JSDOM(page(head)).window.document, ref);
  assert.equal(run(`<link rel="canonical" href="${PAGE_URL}"><meta property="og:url" content="${other}">`), '');
  assert.match(run(`<link rel="canonical" href="${PAGE_URL}"><meta property="og:url" content="${PAGE_URL}?utm_source=x">`), /credito/);
  // Feed: `link` giusto e `id` URL di un'altra notizia = voce rifiutata.
  const atom = (id) => `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>X</title><id>${id}</id><link href="${PAGE_URL}"/><summary>${FEED_BODY()}</summary></entry></feed>`;
  assert.equal(extractFeedText(atom(other), REF), '');
  assert.ok(extractFeedText(atom(PAGE_URL), REF).length > 200);
  // Un `id` che non e' un URL non e' un conflitto.
  assert.ok(extractFeedText(atom('tag:example.ch,2026:123'), REF).length > 200);
  const rss = (guid) => `<rss version="2.0"><channel><item><title>X</title><link>${PAGE_URL}</link><guid>${guid}</guid><description>${FEED_BODY()}</description></item></channel></rss>`;
  assert.equal(extractFeedText(rss(other), REF), '');
  assert.ok(extractFeedText(rss(PAGE_URL), REF).length > 200);
});

test('feed: solo i campi senza prefisso, Atom dichiarato e content:encoded con il suo namespace', () => {
  const CONTENT = 'http://purl.org/rss/1.0/modules/content/';
  const caption = 'DIDASCALIA-MEDIA ' + OTHER_FACT.repeat(2);
  const rss = (nsDecl, fields) => `<rss version="2.0" ${nsDecl}><channel><item><title>X</title><link>${PAGE_URL}</link>${fields}</item></channel></rss>`;
  const own = `<description>${FEED_BODY()}</description>`;
  // media:description esclusa.
  const media = extractFeedText(rss('xmlns:media="http://search.yahoo.com/mrss/"', `${own}<media:description>${caption}</media:description>`), REF);
  assert.ok(media.length > 200);
  assert.doesNotMatch(media, /DIDASCALIA-MEDIA/);
  assert.equal(extractFeedText(rss('xmlns:media="http://search.yahoo.com/mrss/"', `<media:description>${caption}</media:description><media:content>${caption}</media:content>`), REF), '');
  // content:encoded con namespace dichiarato: accettato, anche con un altro prefisso.
  assert.ok(extractFeedText(rss(`xmlns:content="${CONTENT}"`, `<content:encoded><![CDATA[<p>${FEED_BODY()}</p>]]></content:encoded>`), REF).length > 200);
  assert.ok(extractFeedText(rss(`xmlns:ce="${CONTENT}"`, `<ce:encoded><![CDATA[<p>${FEED_BODY()}</p>]]></ce:encoded>`), REF).length > 200);
  // Prefisso non dichiarato o mappato su un altro URI: escluso.
  assert.equal(extractFeedText(rss('', `<content:encoded><![CDATA[<p>${FEED_BODY()}</p>]]></content:encoded>`), REF), '');
  assert.equal(extractFeedText(rss('xmlns:content="http://example.org/altro"', `<content:encoded><![CDATA[<p>${FEED_BODY()}</p>]]></content:encoded>`), REF), '');
  // Un `encoded` senza prefisso non e' content:encoded.
  assert.equal(extractFeedText(rss('', `<encoded>${FEED_BODY()}</encoded>`), REF), '');
  // Atom con prefisso dichiarato: summary/content accettati.
  const atom = `<a:feed xmlns:a="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><a:entry><a:title>X</a:title><a:link href="${PAGE_URL}"/>`
    + `<a:summary>${FEED_BODY()}</a:summary><media:description>${caption}</media:description></a:entry></a:feed>`;
  const atomText = extractFeedText(atom, REF);
  assert.ok(atomText.length > 200);
  assert.doesNotMatch(atomText, /DIDASCALIA-MEDIA/);
});

// ── Rilievi della review (01:05Z) ────────────────────────────────────────
test('feed: i namespace si risolvono nello scope XML effettivo, non sull\'intero documento', () => {
  const ATOM = 'http://www.w3.org/2005/Atom';
  const body = FEED_BODY();
  const OTHER = 'https://www.example.ch/news/altra';
  // Atom con prefisso valido: ok.
  const prefixed = `<a:feed xmlns:a="${ATOM}"><a:entry><a:title>X</a:title><a:link href="${PAGE_URL}"/><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.ok(extractFeedText(prefixed, REF).length > 200);
  // Atom con namespace predefinito: ok.
  const dflt = `<feed xmlns="${ATOM}"><entry><title>X</title><link href="${PAGE_URL}"/><summary>${body}</summary></entry></feed>`;
  assert.ok(extractFeedText(dflt, REF).length > 200);
  // Atom con prefisso: un `link` SENZA prefisso non e' Atom (nessun namespace predefinito), quindi non e' identita'.
  const bareLink = `<a:feed xmlns:a="${ATOM}"><a:entry><a:title>Altra</a:title><a:link href="${OTHER}"/><link>${PAGE_URL}</link><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.equal(extractFeedText(bareLink, REF), '');
  // ... ne' un campo di testo senza namespace porta il testo della fonte.
  const bareText = `<a:feed xmlns:a="${ATOM}"><a:entry><a:title>X</a:title><a:link href="${PAGE_URL}"/><summary>${OTHER_FACT.repeat(3)}</summary></a:entry></a:feed>`;
  assert.equal(extractFeedText(bareText, REF), '');
  // Un prefisso dichiarato SOLO fuori scope (su un fratello) non vale per l'elemento che lo usa.
  const outOfScope = `<a:feed xmlns:a="${ATOM}"><a:entry><a:title>Altra</a:title><a:link href="${OTHER}"/><a:summary>${body}</a:summary></a:entry>`
    + `<a:entry xmlns:z="${ATOM}"><a:title>X</a:title></a:entry><a:entry><a:title>Y</a:title><z:id>${PAGE_URL}</z:id><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.equal(extractFeedText(outOfScope, REF), '');
  // Lo stesso prefisso dichiarato sull'antenato diretto vale.
  const inScope = `<a:feed xmlns:a="${ATOM}"><a:entry xmlns:z="${ATOM}"><a:title>Y</a:title><z:id>${PAGE_URL}</z:id><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.ok(extractFeedText(inScope, REF).length > 200);
  // Un prefisso ridefinito su un elemento figlio verso un'altro URI non e' piu' Atom.
  const redefined = `<a:feed xmlns:a="${ATOM}"><a:entry><a:title>Y</a:title><a:link xmlns:a="http://example.org/ext" href="${PAGE_URL}"/><a:summary>${body}</a:summary></a:entry></a:feed>`;
  assert.equal(extractFeedText(redefined, REF), '');
  // Atom: content:encoded non e' un campo Atom.
  const atomEncoded = `<feed xmlns="${ATOM}" xmlns:content="http://purl.org/rss/1.0/modules/content/"><entry><title>X</title><link href="${PAGE_URL}"/>`
    + `<content:encoded>${body}</content:encoded></entry></feed>`;
  assert.equal(extractFeedText(atomEncoded, REF), '');
  // RSS 2.0 con `content:encoded`: ok; con namespace dichiarato solo sull'item: ok; senza dichiarazione o con altro URI: no.
  const rss = (decl, itemDecl) => `<rss version="2.0" ${decl}><channel><item ${itemDecl}><title>X</title><link>${PAGE_URL}</link>`
    + `<content:encoded><![CDATA[<p>${body}</p>]]></content:encoded></item></channel></rss>`;
  const CONTENT = 'http://purl.org/rss/1.0/modules/content/';
  assert.ok(extractFeedText(rss(`xmlns:content="${CONTENT}"`, ''), REF).length > 200);
  assert.ok(extractFeedText(rss('', `xmlns:content="${CONTENT}"`), REF).length > 200);
  assert.equal(extractFeedText(rss('', ''), REF), '');
  assert.equal(extractFeedText(rss('xmlns:content="http://example.org/altro"', ''), REF), '');
  // RSS 2.0 con un namespace predefinito diverso: gli elementi non sono piu' senza namespace.
  const rssDefault = `<rss version="2.0" xmlns="http://example.org/altro"><channel><item><title>X</title><link>${PAGE_URL}</link><description>${body}</description></item></channel></rss>`;
  assert.equal(extractFeedText(rssDefault, REF), '');
  // Un `link` annidato in un elemento di estensione della voce non e' il link della voce.
  const nested = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><item><title>Altra</title><link>${OTHER}</link>`
    + `<media:group><link>${PAGE_URL}</link></media:group><description>${body}</description></item></channel></rss>`;
  assert.equal(extractFeedText(nested, REF), '');
  // Un attributo `href` con `>` tra apici non rompe l'analisi.
  const gt = `<feed xmlns="${ATOM}"><entry><title>X</title><link title="a > b" href="${PAGE_URL}"/><summary>${body}</summary></entry></feed>`;
  assert.ok(extractFeedText(gt, REF).length > 200);
  // HTML non chiuso dentro un campo non-CDATA non sposta la voce.
  const sloppy = `<rss version="2.0"><channel><item><title>X</title><link>${PAGE_URL}</link><description>${body}<br></description></item>`
    + `<item><title>Altra</title><link>${OTHER}</link><description>${OTHER_FACT.repeat(3)}</description></item></channel></rss>`;
  const sloppyText = extractFeedText(sloppy, REF);
  assert.ok(sloppyText.length > 200);
  assert.doesNotMatch(sloppyText, /valico/);
});

test('JSON-LD: URL corrispondente ok; senza URL conta la headline, con un URL diverso mai', () => {
  const doc = (node) => new JSDOM(ldPage(node)).window.document;
  const ref = referenceOf(REF);
  // URL corrispondente: ok (url, @id, mainEntityOfPage).
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: PAGE_URL })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ '@id': PAGE_URL })), ref), /credito/);
  assert.match(jsonLdText(doc(ARTICLE_LD({ mainEntityOfPage: { '@id': PAGE_URL } })), ref), /credito/);
  // Senza URL, con headline coincidente: accettato (il titolo e' la prova quando nessun URL e' dichiarato).
  assert.match(jsonLdText(doc(ARTICLE_LD()), ref), /credito/);
  // Con un URL diverso, anche a headline uguale: scartato.
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: 'https://www.example.ch/news/altra' })), ref), '');
  // Un nodo senza URL su una pagina il cui canonical punta a un'altra notizia: scartato.
  const refuted = `<html><head><link rel="canonical" href="https://www.example.ch/news/altra"><script type="application/ld+json">${JSON.stringify(ARTICLE_LD())}</script></head><body>${NAV12}</body></html>`;
  assert.equal(jsonLdText(new JSDOM(refuted).window.document, ref), '');
});

test('URL con parametri ripetuti: `id=1&id=2` e `id=2&id=1` non sono la stessa notizia', () => {
  const ref = referenceOf({ sourceUrl: 'https://www.example.ch/news?id=1&id=2', headline: 'Titolo diverso' });
  const ld = (url) => new JSDOM(ldPage(ARTICLE_LD({ url }))).window.document;
  assert.match(jsonLdText(ld('https://example.ch/news?id=1&id=2&utm_source=x'), ref), /credito/);
  assert.equal(jsonLdText(ld('https://example.ch/news?id=2&id=1'), ref), '');
  // Chiavi distinte: l'ordine fra chiavi non conta.
  const keyed = referenceOf({ sourceUrl: 'https://www.example.ch/news?b=2&a=1', headline: 'Titolo diverso' });
  assert.match(jsonLdText(ld('https://example.ch/news?a=1&b=2'), keyed), /credito/);
});

test('risultato principale: la lunghezza non basta, servono identita\' e redirect', () => {
  const LONG = `<p>${FACT}</p>`.repeat(16);
  const page = (head, url) => ({ html: `<html><head>${head}</head><body><article>${LONG}</article></body></html>`, ref: { sourceUrl: PAGE_URL, finalUrl: url, headline: HEADLINE } });
  const run = (head, url) => { const { html, ref } = page(head, url); return extractArticleTextRecovering(html, ref); };
  // Home (o percorso padre) con 2000+ caratteri ma URL diverso: scartata.
  const homeResult = run(`<link rel="canonical" href="https://www.example.ch/">`, 'https://www.example.ch/');
  assert.ok(String(page('', '').html).length > 2000);
  assert.equal(homeResult.usable, false);
  assert.equal(homeResult.method, 'identity-rejected');
  assert.equal(homeResult.text, '');
  // Redirect alla radice anche senza canonical: scartata.
  assert.equal(run('', 'https://www.example.ch/').usable, false);
  assert.equal(run('', 'https://www.example.ch/news/').usable, false);
  // Canonical di un'altra notizia: scartata.
  assert.equal(run('<link rel="canonical" href="https://www.example.ch/news/altra">', PAGE_URL).usable, false);
  assert.equal(run('<meta property="og:url" content="https://www.example.ch/news/altra">', undefined).usable, false);
  // Redirect altrove (ne' radice ne' padre) senza canonical che lo provi: scartata.
  assert.equal(run('', 'https://www.example.ch/news/credito-nuovo-slug').usable, false);
  // Controcasi fedeli: canonical corrispondente, o nessuna dichiarazione ma indirizzo scaricato = richiesto.
  const ok = run(`<link rel="canonical" href="${PAGE_URL}">`, PAGE_URL);
  assert.equal(ok.usable, true);
  assert.equal(ok.recovered, false);
  assert.equal(run('', PAGE_URL).usable, true);
  assert.equal(run('', `${PAGE_URL}/?utm_source=x`).usable, true);
  // Redirect a un altro slug con canonical = URL finale: il target non si autocertifica, scartata.
  assert.equal(run('<link rel="canonical" href="https://www.example.ch/news/credito-nuovo-slug">', 'https://www.example.ch/news/credito-nuovo-slug').usable, false);
  // Con il titolo uguale come prova indipendente: ok.
  assert.equal(run(`<link rel="canonical" href="https://www.example.ch/news/credito-nuovo-slug"><meta property="og:title" content="${HEADLINE}">`, 'https://www.example.ch/news/credito-nuovo-slug').usable, true);
  // Senza nessun riferimento alla notizia non c'e' prova: scartata.
  assert.equal(extractArticleTextRecovering(page('', '').html).usable, false);
});

// ── Funzione unica `verifySourceIdentity` (SRC-2) ─────────────────────────
const LONG_BODY = (fact) => fact.repeat(8);
const LONG_FACT_OTHER = LONG_BODY(OTHER_FACT);
const LONG_FACT_OWN = LONG_BODY(FACT);

test('verifySourceIdentity: URL relativi risolti contro l\'URL finale; basta un discordante; titolo solo senza URL', () => {
  const ref = referenceOf({ sourceUrl: PAGE_URL, headline: HEADLINE });
  const v = (declared) => verifySourceIdentity(declared, ref);
  assert.deepEqual(v({ urls: ['/news/credito-strada-cantonale'] }), { verdict: 'match', by: 'url' });
  assert.equal(v({ urls: ['/news/altra'] }).verdict, 'mismatch');
  assert.equal(v({ urls: ['altra'] }).verdict, 'mismatch');
  // Un discordante basta anche se un altro coincide.
  assert.equal(v({ urls: [PAGE_URL, '/news/altra'] }).verdict, 'mismatch');
  // Titolo: solo senza URL dichiarato.
  assert.deepEqual(v({ titles: [HEADLINE] }), { verdict: 'match', by: 'title' });
  assert.equal(v({ urls: ['/news/altra'], titles: [HEADLINE] }).verdict, 'mismatch');
  assert.equal(v({ titles: ['Altro titolo'] }).verdict, 'unknown');
  // Risolti contro l'URL FINALE dopo un redirect lecito.
  const redirected = referenceOf({ sourceUrl: PAGE_URL, finalUrl: 'https://www.example.ch/archivio/2026/nuovo-slug', headline: HEADLINE });
  // L'URL finale da solo non prova: serve il titolo uguale (o lo slug/id conservato, vedi sotto).
  assert.equal(verifySourceIdentity({ urls: ['nuovo-slug'] }, redirected).verdict, 'mismatch');
  assert.deepEqual(verifySourceIdentity({ urls: ['nuovo-slug'], titles: [HEADLINE] }, redirected), { verdict: 'match', by: 'title' });
  assert.equal(verifySourceIdentity({ urls: ['/news/altra'] }, redirected).verdict, 'mismatch');
});

test('@graph con due nodi: quello lungo di un\'altra notizia non vince, si usa il nodo giusto o nessuno', () => {
  const wrong = { '@type': 'NewsArticle', headline: 'Incidente al valico', url: 'https://www.example.ch/news/incidente', articleBody: LONG_FACT_OTHER };
  const right = { '@type': 'NewsArticle', headline: HEADLINE, url: PAGE_URL, articleBody: LONG_BODY(FACT).slice(0, 700) };
  assert.ok(wrong.articleBody.length > right.articleBody.length);
  // Il percorso principale (estrattore) prenderebbe il corpo piu' lungo del grafo: qui il nodo sbagliato e' escluso.
  const both = extractArticleTextRecovering(ldPage({ '@graph': [wrong, right] }), REF);
  assert.equal(both.method, 'jsonld');
  assert.equal(both.usable, true);
  assert.match(both.text, /credito di 120 000/);
  assert.doesNotMatch(both.text, /valico|camion/);
  // Senza nodo giusto: nessun testo del nodo estraneo, pagina inutilizzabile.
  const onlyWrong = extractArticleTextRecovering(ldPage({ '@graph': [wrong, { '@type': 'WebSite', url: PAGE_URL }] }), REF);
  assert.equal(onlyWrong.usable, false);
  assert.doesNotMatch(onlyWrong.text, /valico|camion/);
  // Nodo singolo (senza @graph) di un'altra notizia: stesso esito.
  const single = extractArticleTextRecovering(ldPage(wrong), REF);
  assert.equal(single.usable, false);
  assert.doesNotMatch(single.text, /valico|camion/);
  // Il nodo piu' lungo fra quelli validi, e il suo datePublished.
  const rightDated = { ...right, datePublished: '2026-12-01T08:00:00+01:00' };
  const dated = extractArticleTextRecovering(ldPage({ '@graph': [wrong, rightDated] }), REF);
  assert.equal(dated.publishedAt, '2026-12-01T07:00:00.000Z');
});

test('canonical relativo discordante: rifiuto (anche con og:url uguale alla richiesta)', () => {
  const page = (head) => `<html><head>${head}</head><body><article><h1>${HEADLINE}</h1>${para(FACT)}</article></body></html>`;
  const og = `<meta property="og:url" content="${PAGE_URL}">`;
  assert.equal(thirdFallback(page(`<link rel="canonical" href="/news/altra">${og}`)), '');
  assert.equal(thirdFallback(page(`<link rel="canonical" href="altra">${og}`)), '');
  assert.match(thirdFallback(page(`<link rel="canonical" href="/news/credito-strada-cantonale">${og}`)), /credito/);
  // Percorso principale: lungo, ma con canonical relativo di un'altra notizia.
  const LONG = `<p>${FACT}</p>`.repeat(16);
  const long = (head) => extractArticleTextRecovering(`<html><head>${head}</head><body><article>${LONG}</article></body></html>`, { ...REF, finalUrl: PAGE_URL });
  assert.equal(long(`<link rel="canonical" href="/news/altra">${og}`).method, 'identity-rejected');
  assert.equal(long('<link rel="canonical" href="/news/credito-strada-cantonale">').usable, true);
  // JSON-LD: url relativo di un'altra notizia.
  const doc = (node) => new JSDOM(ldPage(node)).window.document;
  assert.equal(jsonLdText(doc(ARTICLE_LD({ url: '/news/altra', mainEntityOfPage: PAGE_URL })), referenceOf(REF)), '');
  assert.match(jsonLdText(doc(ARTICLE_LD({ url: '/news/credito-strada-cantonale' })), referenceOf(REF)), /credito/);
});

test('redirect: titolo uguale e nessun URL dichiarato = accettato; titolo diverso e nessun URL = rifiuto', () => {
  const finalUrl = 'https://www.example.ch/news/credito-nuovo-slug';
  const LONG = `<p>${FACT}</p>`.repeat(16);
  const run = (head, body = '') => extractArticleTextRecovering(`<html><head>${head}</head><body>${body}<article>${LONG}</article></body></html>`, { sourceUrl: PAGE_URL, finalUrl, headline: HEADLINE });
  // Percorso principale.
  assert.equal(run('', `<h1>${HEADLINE}</h1>`).usable, true);
  assert.equal(run(`<meta property="og:title" content="${HEADLINE}">`).usable, true);
  assert.equal(run('', '<h1>Una notizia diversa</h1>').method, 'identity-rejected');
  assert.equal(run('').method, 'identity-rejected');
  // Ripiego meta + paragrafi.
  const ref = referenceOf({ sourceUrl: PAGE_URL, finalUrl, headline: HEADLINE });
  const run3 = (head, body) => metaAndParagraphsText(new JSDOM(`<html><head>${head}</head><body>${body}<main>${para(FACT)}</main></body></html>`).window.document, ref);
  assert.match(run3('', `<h1>${HEADLINE}</h1>`), /credito/);
  assert.equal(run3('', '<h1>Una notizia diversa</h1>'), '');
  // Il redirect alla radice resta rifiutato anche con il titolo uguale.
  assert.equal(extractArticleTextRecovering(`<html><body><h1>${HEADLINE}</h1><article>${LONG}</article></body></html>`, { sourceUrl: PAGE_URL, finalUrl: 'https://www.example.ch/', headline: HEADLINE }).method, 'identity-rejected');
});

test('feed RSS e Atom: la voce passa dalla stessa funzione (link relativo risolto, titolo solo senza URL)', () => {
  const body = FEED_BODY();
  const atom = (href, title = HEADLINE) => `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>${title}</title><link href="${href}"/><summary>${body}</summary></entry></feed>`;
  const rss = (link, title = HEADLINE) => `<rss version="2.0"><channel><item><title>${title}</title>${link ? `<link>${link}</link>` : ''}<description>${body}</description></item></channel></rss>`;
  const opts = { ...REF, finalUrl: PAGE_URL };
  // Link relativo: risolto contro l'URL finale.
  assert.ok(extractFeedText(atom('/news/credito-strada-cantonale'), opts).length > 200);
  assert.equal(extractFeedText(atom('/news/altra'), opts), '');
  assert.ok(extractFeedText(rss('/news/credito-strada-cantonale'), opts).length > 200);
  assert.equal(extractFeedText(rss('/news/altra'), opts), '');
  // Titolo uguale con link di un'altra notizia: rifiutato; senza link: accettato.
  assert.equal(extractFeedText(rss('https://www.example.ch/news/altra'), opts), '');
  assert.ok(extractFeedText(rss(''), opts).length > 200);
  assert.equal(extractFeedText(rss('', 'Altro titolo'), opts), '');
});

// ── SRC-3: radice XML, redirect che non si autocertificano ────────────────
const FEED_ITEM = (link) => `<title>${HEADLINE}</title><link>${link}</link><description>${FEED_BODY()}</description>`;

test('readXmlRootTag: nome e attributi con virgolette, dopo prologo, commenti, PI e DOCTYPE', () => {
  const root = readXmlRootTag('\uFEFF<?xml version="1.0"?><!-- <fake a="1"> --><?pi x?><!DOCTYPE feed [<!ENTITY e "a>b">]><feed xml:lang="a>b" xmlns=\'http://www.w3.org/2005/Atom\'><entry/></feed>');
  assert.equal(root.local, 'feed');
  assert.equal(root.attrs.get('xml:lang'), 'a>b');
  assert.equal(root.attrs.get('xmlns'), 'http://www.w3.org/2005/Atom');
  assert.equal(readXmlRootTag('<html><body>x</body></html>').local, 'html');
  assert.equal(readXmlRootTag('testo senza tag'), null);
  assert.equal(readXmlRootTag(null), null);
});

test('feed: un attributo con `>` fra virgolette prima di xmlns non impedisce di riconoscere Atom, RSS e RDF', () => {
  const atom = `<feed xml:lang="a>b" xmlns="http://www.w3.org/2005/Atom"><entry><title>${HEADLINE}</title><link href="${PAGE_URL}"/><summary>${FEED_BODY()}</summary></entry></feed>`;
  assert.equal(isFeedDocument(atom), true);
  assert.ok(extractFeedText(atom, REF).length > 200);
  const atomSingle = atom.replace('xml:lang="a>b"', "xml:lang='a>b'");
  assert.equal(isFeedDocument(atomSingle), true);
  assert.equal(extractArticleTextRecovering(atom, REF).method, 'recovered:feed-fields');
  // Un `xmlns` che compare solo dentro il valore di un altro attributo non lo dichiara.
  assert.equal(isFeedDocument('<feed note="xmlns=\'http://www.w3.org/2005/Atom\'"><entry/></feed>'), false);
  // RSS con un commento prima della radice (anche con `>` dentro).
  const rss = `<?xml version="1.0"?><!-- generato da a>b --><rss version="2.0" x="1>2"><channel><item>${FEED_ITEM(PAGE_URL)}</item></channel></rss>`;
  assert.equal(isFeedDocument(rss), true);
  assert.ok(extractFeedText(rss, REF).length > 200);
  // RDF con attributo contenente `>` prima del namespace.
  const rdf = `<rdf:RDF title="a>b" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><item rdf:about="${PAGE_URL}">${FEED_ITEM(PAGE_URL)}</item></rdf:RDF>`;
  assert.equal(isFeedDocument(rdf), true);
  assert.ok(extractFeedText(rdf, REF).length > 200);
  // Una pagina HTML con attributi simili non e' un feed.
  assert.equal(isFeedDocument('<html lang="a>b"><body><rss></rss></body></html>'), false);
});

test('redirect: il target non si autocertifica (URL e canonical propri non bastano)', () => {
  const ref = (finalUrl) => referenceOf({ sourceUrl: PAGE_URL, finalUrl, headline: HEADLINE });
  const other = 'https://www.example.ch/news/tutt-altra-notizia';
  // Redirect a un'ALTRA notizia con canonical su se' stessa: rifiutato.
  assert.equal(verifySourceIdentity({ urls: [other], titles: ['Tutt\'altra notizia'] }, ref(other)).verdict, 'mismatch');
  assert.equal(verifySourceIdentity({ urls: [other] }, ref(other)).verdict, 'mismatch');
  const LONG = `<p>${FACT}</p>`.repeat(16);
  const page = `<html><head><link rel="canonical" href="${other}"><meta property="og:title" content="Tutt'altra notizia"></head><body><article>${LONG}</article></body></html>`;
  const result = extractArticleTextRecovering(page, { sourceUrl: PAGE_URL, finalUrl: other, headline: HEADLINE });
  assert.equal(result.usable, false);
  assert.equal(result.method, 'identity-rejected');
  // Stesso articolo con slug diverso e titolo uguale: accettato (per titolo).
  const sameTitle = 'https://www.example.ch/archivio/nuovo-slug';
  assert.deepEqual(verifySourceIdentity({ urls: [sameTitle], titles: [HEADLINE] }, ref(sameTitle)), { verdict: 'match', by: 'title' });
  const okPage = `<html><head><link rel="canonical" href="${sameTitle}"><meta property="og:title" content="${HEADLINE}"></head><body><article>${LONG}</article></body></html>`;
  assert.equal(extractArticleTextRecovering(okPage, { sourceUrl: PAGE_URL, finalUrl: sameTitle, headline: HEADLINE }).usable, true);
  // Il titolo non salva un URL dichiarato che non e' ne' il richiesto ne' il finale.
  assert.equal(verifySourceIdentity({ urls: ['https://www.example.ch/news/terza'], titles: [HEADLINE] }, ref(sameTitle)).verdict, 'mismatch');
});

test('redirect: lo slug o l\'id numerico del percorso richiesto conservati nell\'URL finale sono la prova', () => {
  const requested = 'https://www.example.ch/news/48213-credito-strada';
  const idKept = referenceOf({ sourceUrl: requested, finalUrl: 'https://www.example.ch/notizie/2026/48213', headline: HEADLINE });
  assert.deepEqual(verifySourceIdentity({ urls: ['https://www.example.ch/notizie/2026/48213'] }, idKept), { verdict: 'match', by: 'url' });
  const idLost = referenceOf({ sourceUrl: requested, finalUrl: 'https://www.example.ch/notizie/2026/99999', headline: HEADLINE });
  assert.equal(verifySourceIdentity({ urls: ['https://www.example.ch/notizie/2026/99999'] }, idLost).verdict, 'mismatch');
  // Le cifre dell'host non sono un id della notizia.
  const hostDigits = referenceOf({ sourceUrl: requested, finalUrl: 'https://www.news48213.example.ch/altro', headline: HEADLINE });
  assert.equal(hostDigits.finalProven, false);
  const slugKept = referenceOf({ sourceUrl: PAGE_URL, finalUrl: 'https://www.example.ch/archivio/credito-strada-cantonale.html', headline: HEADLINE });
  assert.equal(slugKept.finalProven, true);
  assert.equal(verifySourceIdentity({ urls: ['https://www.example.ch/archivio/credito-strada-cantonale.html'] }, slugKept).verdict, 'match');
  // Slug diverso senza id: nessuna prova.
  assert.equal(referenceOf({ sourceUrl: PAGE_URL, finalUrl: 'https://www.example.ch/archivio/altra-cosa-completamente', headline: HEADLINE }).finalProven, false);
});

test('redirect equivalenti (http->https, www, slash finale, tracking) restano la stessa notizia', () => {
  for (const finalUrl of [
    'http://example.ch/news/credito-strada-cantonale',
    'https://example.ch/news/credito-strada-cantonale/',
    `${PAGE_URL}?utm_source=x&fbclid=1`,
  ]) {
    const ref = referenceOf({ sourceUrl: PAGE_URL, finalUrl, headline: HEADLINE });
    assert.equal(ref.redirected, false, finalUrl);
    assert.deepEqual(verifySourceIdentity({ urls: [finalUrl] }, ref), { verdict: 'match', by: 'url' }, finalUrl);
  }
  const html = `<html><head><link rel="canonical" href="http://example.ch/news/credito-strada-cantonale/"></head><body><article>${`<p>${FACT}</p>`.repeat(16)}</article></body></html>`;
  assert.equal(extractArticleTextRecovering(html, { sourceUrl: PAGE_URL, finalUrl: 'http://example.ch/news/credito-strada-cantonale', headline: HEADLINE }).usable, true);
});

test('identita\' per percorso: query e frammento non provano mai, il tracking in query non toglie la prova', () => {
  const requested = 'https://www.example.ch/news/48213';
  const prove = (finalUrl) => referenceOf({ sourceUrl: requested, finalUrl, headline: 'Titolo diverso' }).finalProven;
  // Redirect verso una ricerca con l'id nella query: non provato.
  assert.equal(prove('https://www.example.ch/search?q=48213'), false);
  assert.equal(prove('https://www.example.ch/archivio?id=48213&page=2'), false);
  // Id nel percorso con tracking in query: provato.
  assert.equal(prove('https://www.example.ch/notizie/48213?utm_source=x&fbclid=1'), true);
  // Id solo nel frammento: non provato.
  assert.equal(prove('https://www.example.ch/archivio#48213'), false);
  // La stessa funzione legge richiesto e finale: percorso, slug e id, mai query/frammento.
  const identity = sourceUrlPathIdentity(normalizeSourceUrl('https://www.example.ch/news/48213-credito-strada.html?id=99999#77777'));
  assert.deepEqual(identity.ids, ['48213']);
  assert.equal(identity.slug, '48213-credito-strada');
  assert.equal(identity.pathKey, 'example.ch/news/48213-credito-strada.html');
  assert.deepEqual(sourceUrlPathIdentity(normalizeSourceUrl('https://news48213.example.ch/x')).ids, []);
  // Il verdetto della pagina segue: l'URL finale di una ricerca non entra negli attesi.
  const searchRef = referenceOf({ sourceUrl: requested, finalUrl: 'https://www.example.ch/search?q=48213', headline: 'Titolo diverso' });
  assert.equal(verifySourceIdentity({ urls: ['https://www.example.ch/search?q=48213'] }, searchRef).verdict, 'mismatch');
});

test('pagina: ogni canonical, ogni og:url e ogni url JSON-LD devono corrispondere al target', () => {
  const ref = referenceOf(REF);
  const other = 'https://www.example.ch/news/tutt-altra-notizia';
  const doc = (head) => new JSDOM(`<html><head>${head}</head><body><main><article>${Array.from({ length: 8 }, (_, i) => `<p>${FACT.replace('120 000', `${100 + i} 000`)}</p>`).join('')}</article></main></body></html>`).window.document;
  const ld = (node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
  const good = `<link rel="canonical" href="${PAGE_URL}"><meta property="og:url" content="${PAGE_URL}">`;
  // Il primo dichiara il target, il secondo un'altra notizia: rifiuto, per ogni tipo di dichiarazione.
  for (const head of [
    `${good}<link rel="canonical" href="${other}">`,
    `${good}<meta property="og:url" content="${other}">`,
    `<link rel="alternate canonical" href="${PAGE_URL}"><link rel="canonical nofollow" href="${other}">`,
    `${good}${ld({ '@type': 'NewsArticle', url: other })}`,
    `${good}${ld({ '@type': 'NewsArticle', mainEntityOfPage: { '@id': other } })}`,
    `${good}${ld({ '@graph': [{ '@type': 'NewsArticle', url: PAGE_URL }, { '@type': 'BlogPosting', mainEntityOfPage: other }] })}`,
  ]) {
    assert.equal(metaAndParagraphsText(doc(head), ref), '', head);
  }
  // Tutte coerenti (anche ripetute): accettata. Un nodo non articolo non conta.
  const fine = metaAndParagraphsText(doc(`${good}${good}${ld({ '@type': 'NewsArticle', url: PAGE_URL })}${ld({ '@type': 'Organization', url: 'https://www.example.ch/' })}`), ref);
  assert.ok(fine.length > 200);
  // Nessuna dichiarazione: regola di prima (qui senza titolo coincidente: nessun testo di meta, solo paragrafi se la radice e' verificata).
  assert.equal(metaAndParagraphsText(doc(''), ref), '');
});

test('atom xml:base: feed, voce e discendente rendono assoluti i link relativi prima del confronto', () => {
  const body = (fact) => `<content type="html">&lt;p&gt;${fact.repeat(3)}&lt;/p&gt;</content>`;
  const atom = (entries, feedBase = 'https://www.example.ch/') => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xml:base="${feedBase}">${entries}</feed>`;
  const requested = { sourceUrl: PAGE_URL, headline: 'Titolo diverso' };
  // Base sul feed: `news/credito-strada-cantonale` -> https://www.example.ch/news/credito-strada-cantonale.
  const viaFeed = atom(`<entry><title>A</title><link rel="alternate" href="news/credito-strada-cantonale"/>${body(FACT)}</entry>`
    + `<entry><title>B</title><link rel="alternate" href="news/altra"/>${body(OTHER_FACT)}</entry>`);
  assert.match(extractFeedText(viaFeed, requested), /credito di 120 000 franchi/);
  assert.doesNotMatch(extractFeedText(viaFeed, requested), /valico|camion/);
  // Base sulla voce, che ridefinisce quella del feed (percorso relativo alla base del feed).
  const viaEntry = atom(`<entry xml:base="news/"><title>A</title><link rel="alternate" href="credito-strada-cantonale"/>${body(FACT)}</entry>`
    + `<entry xml:base="altro/"><title>B</title><link rel="alternate" href="credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`);
  assert.match(extractFeedText(viaEntry, requested), /credito di 120 000 franchi/);
  assert.doesNotMatch(extractFeedText(viaEntry, requested), /valico|camion/);
  // Base sul discendente (il link) che ridefinisce quella della voce.
  const viaLink = atom(`<entry xml:base="https://altro.example.org/x/"><title>A</title><link rel="alternate" xml:base="https://www.example.ch/news/" href="credito-strada-cantonale"/>${body(FACT)}</entry>`);
  assert.match(extractFeedText(viaLink, requested), /credito di 120 000 franchi/);
  assert.doesNotMatch(extractFeedText(viaLink, requested), /valico|camion/);
  // Un'identita' diversa resta rifiutata: stessa href relativa, base di un'altra notizia/sito.
  const otherBase = atom(`<entry xml:base="https://www.example.ch/altre/"><title>A</title><link rel="alternate" href="credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`);
  assert.equal(extractFeedText(otherBase, requested), '');
  const otherSite = atom(`<entry><title>A</title><link rel="alternate" href="news/credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`, 'https://www.altro.ch/');
  assert.equal(extractFeedText(otherSite, requested), '');
  // Base relativa senza antenato assoluto: non risolvibile, mai ripiego sul percorso grezzo
  // ne' sul titolo uguale a quello richiesto.
  const unresolved = atom(`<entry><title>${HEADLINE}</title><link rel="alternate" href="news/credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`, 'relativa/');
  assert.equal(extractFeedText(unresolved, REF), '');
  // xml:base vuoto (XML Base: eredita dall'antenato, non e' 'assente').
  // Con base assoluta sul feed resta valida; senza base assoluta il link relativo
  // non si completa mai con la base dell'articolo richiesto (verdetto unknown).
  const emptyOnEntry = atom(`<entry xml:base=""><title>A</title><link rel="alternate" href="news/credito-strada-cantonale"/>${body(FACT)}</entry>`
    + `<entry xml:base=""><title>B</title><link rel="alternate" href="news/altra"/>${body(OTHER_FACT)}</entry>`);
  assert.match(extractFeedText(emptyOnEntry, requested), /credito di 120 000 franchi/);
  assert.doesNotMatch(extractFeedText(emptyOnEntry, requested), /valico|camion/);
  const emptyOnFeed = atom(`<entry><title>${HEADLINE}</title><link rel="alternate" href="credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`, '');
  assert.equal(extractFeedText(emptyOnFeed, REF), '');
  const emptyBoth = atom(`<entry xml:base=""><title>${HEADLINE}</title><link rel="alternate" xml:base="" href="credito-strada-cantonale"/>${body(OTHER_FACT)}</entry>`, '');
  assert.equal(extractFeedText(emptyBoth, REF), '');
  const noBaseAtAll = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry xml:base=""><title>${HEADLINE}</title><link rel="alternate" href="credito-strada-cantonale"/>${body(OTHER_FACT)}</entry></feed>`;
  assert.equal(extractFeedText(noBaseAtAll, REF), '');
});
