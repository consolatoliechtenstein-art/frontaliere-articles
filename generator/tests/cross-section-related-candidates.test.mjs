import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  DEFAULT_LOAD_TIMEOUT_MS,
  MAX_CONCURRENT_FETCHES,
  buildSectionCandidates,
  engineUsesCrossSectionCandidates,
  crossSectionCandidatesForRender,
  loadPublishedCrossSectionCandidates,
  resetCrossSectionCandidatesMemo,
  sitemapLocPaths,
} from '../../scripts/lib/cross-section-related-candidates.mjs';
import { sectionLocalePagePredicate, sectionSourceSurfaces } from '../../scripts/lib/corpus-sections.mjs';
import { SECTION_PATHS, buildSitemap, buildFamilySectionSitemap } from '../../scripts/lib/build-sitemap.mjs';

// I test che non riguardano i corpi dichiarano «ogni pagina esiste»: il predicato
// resta obbligatorio, e dal checkout non dipende l'esito.
const ALL_PAGES = { localePagePredicate: () => () => true };
const PATHS = { it: '/blog/', en: '/en/blog/', de: '/de/blog/', fr: '/fr/blog/' };
const meta = (locale, id, title) => ({ [`blog.article.${id}.title`]: `${title} ${locale}`, [`blog.article.${id}.excerpt`]: `exc ${locale}` });
const section = (over = {}) => ({
  name: 'frontaliere',
  paths: PATHS,
  registry: [{ id: 'a1', date: '2026-11-20' }, { id: 'a2', date: '2026-11-21' }],
  slugMap: {
    a1: { it: 'uno', en: 'one', de: 'eins', fr: 'un' },
    a2: { it: 'due', en: 'two' },
  },
  metaByLocale: {
    it: { ...meta('it', 'a1', 'Uno'), ...meta('it', 'a2', 'Due') },
    en: { ...meta('en', 'a1', 'One'), ...meta('en', 'a2', 'Two') },
    de: meta('de', 'a1', 'Eins'),
    fr: meta('fr', 'a1', 'Un'),
  },
  indexablePaths: new Set(['/blog/uno/', '/en/blog/one/', '/de/blog/eins/', '/fr/blog/un/', '/blog/due/', '/en/blog/two/']),
  hasLocalePage: () => true,
  ...over,
});

test('sitemapLocPaths keeps only site paths', () => {
  const xml = '<urlset><url><loc>https://frontaliereticino.ch/blog/uno/</loc></url><url><loc>https://altro.example/x/</loc></url><url><loc>not a url</loc></url></urlset>';
  assert.deepEqual([...sitemapLocPaths(xml)], ['/blog/uno/']);
});

test('candidates carry every published locale and nothing guessed', () => {
  const [a1, a2] = buildSectionCandidates(section());
  assert.deepEqual(Object.keys(a1.locales).sort(), ['de', 'en', 'fr', 'it']);
  assert.equal(a1.locales.en.href, '/en/blog/one/');
  assert.equal(a1.locales.it.title, 'Uno it');
  // a2 has no de/fr slug: those locales are absent, not invented.
  assert.deepEqual(Object.keys(a2.locales).sort(), ['en', 'it']);
});

test('an article with a de slug and meta but no de body has no de candidate; without the predicate the build throws', () => {
  // Esempio inventato: `a1` ha slug e meta de, ma il corpo de non esiste.
  const noDeBody = (id, locale) => !(id === 'a1' && locale === 'de');
  const [a1, a2] = buildSectionCandidates(section({ hasLocalePage: noDeBody }));
  assert.deepEqual(Object.keys(a1.locales).sort(), ['en', 'fr', 'it']);
  assert.deepEqual(Object.keys(a2.locales).sort(), ['en', 'it']);
  const { hasLocalePage: _dropped, ...withoutPredicate } = section();
  assert.throws(() => buildSectionCandidates(withoutPredicate), /hasLocalePage e' obbligatorio/);
  assert.throws(() => buildSectionCandidates(section({ hasLocalePage: null })), /hasLocalePage e' obbligatorio/);
});

test('with the real predicate (bodies on disk) the same article has no de candidate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-section-bodies-'));
  try {
    const bodyDir = path.join(root, sectionSourceSurfaces('frontaliere').bodyDir);
    for (const [locale, ids] of Object.entries({ it: ['a1', 'a2'], en: ['a1', 'a2'], de: ['a2'], fr: ['a1'] })) {
      fs.mkdirSync(path.join(bodyDir, locale), { recursive: true });
      for (const id of ids) fs.writeFileSync(path.join(bodyDir, locale, `${id}.ts`), '');
    }
    const base = section();
    const hasLocalePage = sectionLocalePagePredicate(fs, path, root, 'frontaliere', { urlSlugs: base.slugMap, legacyIds: new Set() });
    const [a1] = buildSectionCandidates({ ...base, hasLocalePage });
    assert.deepEqual(Object.keys(a1.locales).sort(), ['en', 'fr', 'it'], 'a1 ha slug e meta de ma non il corpo de');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the loader builds the predicate of each OTHER section from its published slug map and the given root', async () => {
  const { fetchImpl } = api();
  const calls = [];
  const spy = (fsImpl, np, root, name, options) => {
    calls.push({ fsImpl, root, name, slugIds: Object.keys(options.urlSlugs) });
    return () => true;
  };
  await loadPublishedCrossSectionCandidates({
    apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl, root: '/radice/inventata', localePagePredicate: spy,
  });
  assert.deepEqual(calls.map(({ name, root, slugIds }) => [name, root, slugIds]), [['svizzera', '/radice/inventata', ['s1']]]);
  assert.equal(calls[0].fsImpl, fs);
});

test('a path missing from the section sitemap (noindex / shadowed) is never a candidate', () => {
  const candidates = buildSectionCandidates(section({ indexablePaths: new Set(['/blog/uno/', '/en/blog/one/']) }));
  assert.deepEqual(candidates.map((c) => c.articleId), ['a1']);
  assert.deepEqual(Object.keys(candidates[0].locales).sort(), ['en', 'it']);
  assert.deepEqual(buildSectionCandidates(section({ indexablePaths: new Set() })), []);
});

test('fallback-translated locales are not published locales', () => {
  const [a1] = buildSectionCandidates(section({ fallbackReasons: { a1: { de: 'machine-fallback' } } }));
  assert.equal(a1.locales.de, undefined);
});

const api = (commit = 'c1', slugsCommit = commit, { files: declared = true, hashes = true } = {}) => {
  const sec = section();
  const files = {
    'manifest.json': { commit },
    'slugs.json': { commit: slugsCommit, blog: sec.slugMap, swiss: { s1: { it: 'ch-uno', en: 'ch-one', de: 'ch-eins', fr: 'ch-un' } }, fallbackReasons: {} },
    'articles.json': [{ id: 'a1', date: '2026-11-20', commit }, { id: 'a2', date: '2026-11-21', commit }, { id: 'old', commit: 'zzz' }],
    'swiss-articles.json': [{ id: 's1', date: '2026-11-22', commit }],
    'sitemap-blog.xml': '<urlset><url><loc>https://frontaliereticino.ch/articoli-frontaliere/uno/</loc></url></urlset>',
    'sitemap-blog-ch.xml': '<urlset><url><loc>https://frontaliereticino.ch/articoli-svizzera/ch-uno/</loc></url></urlset>',
  };
  for (const loc of ['it', 'en', 'de', 'fr']) {
    files[`meta-${loc}.json`] = sec.metaByLocale[loc];
    files[`meta-ch-${loc}.json`] = meta(loc, 's1', 'Svizzera');
  }
  // manifest.files dichiara i byte, manifest.fileHashes lo SHA-256, di meta e sitemap, come fa build-api.mjs.
  if (declared) {
    const bound = Object.entries(files).filter(([name]) => name.startsWith('meta-') || name.startsWith('sitemap-'));
    const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
    files['manifest.json'] = {
      commit,
      files: Object.fromEntries(bound.map(([name, value]) => [name, Buffer.byteLength(text(value), 'utf8')])),
      ...(hashes ? { fileHashes: Object.fromEntries(bound.map(([name, value]) => [name, createHash('sha256').update(text(value), 'utf8').digest('hex')])) } : {}),
    };
  }
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    const key = url.replace('https://api.test/', '');
    if (!(key in files)) return { ok: false, status: 404 };
    const value = files[key];
    return { ok: true, status: 200, json: async () => value, text: async () => (typeof value === 'string' ? value : JSON.stringify(value)) };
  };
  return { fetchImpl, fetched };
};
const SECTIONS = [
  { section: 'frontaliere', api: { family: null, registry: 'articles.json', slugsKey: 'blog', sitemap: 'sitemap-blog.xml', metaFile: (l) => `meta-${l}.json` } },
  { section: 'svizzera', api: { family: null, registry: 'swiss-articles.json', slugsKey: 'swiss', sitemap: 'sitemap-blog-ch.xml', metaFile: (l) => `meta-ch-${l}.json` } },
];

test('loader reads other sections over HTTP, skips the current one and unindexed pages', async () => {
  const { fetchImpl, fetched } = api();
  const candidates = await loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test/', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl });
  assert.deepEqual(candidates.map((c) => `${c.section}:${c.articleId}`), ['svizzera:s1']);
  assert.ok(fetched.every((url) => url.startsWith('https://api.test/')));
  assert.ok(!fetched.some((url) => url.includes('articles.json') && !url.includes('swiss')));
  const fromChSide = await loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'svizzera', sections: SECTIONS, fetchImpl });
  // `old` belongs to another commit and a2 is not in the sitemap: only a1 qualifies.
  assert.deepEqual(fromChSide.map((c) => c.articleId), ['a1']);
});

test('documents of different commits are refused', async () => {
  const { fetchImpl } = api('c1', 'c2');
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl }),
    /commit/,
  );
});

test('render helper is fail-open, honours the kill switch and loads once', async () => {
  resetCrossSectionCandidatesMemo();
  const warnings = [];
  const failing = async () => ({ ok: false, status: 503 });
  const value = await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES,
    currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, logger: { warn: (m) => warnings.push(m) }, fetchImpl: failing, engineUses: true,
  });
  assert.deepEqual(value, []);
  assert.equal(warnings.length, 1);
  resetCrossSectionCandidatesMemo();
  const { fetchImpl, fetched } = api();
  assert.deepEqual(await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES, currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: { CROSS_SECTION_RELATED: '0' }, fetchImpl, engineUses: true }), []);
  assert.equal(fetched.length, 0);
  const first = await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES, currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: true, logger: { warn() {} } });
  const count = fetched.length;
  assert.equal(await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES, currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: true }), first);
  assert.equal(fetched.length, count);
  resetCrossSectionCandidatesMemo();
});

test('the render pipeline passes the candidates to renderArticlePages', () => {
  const src = fs.readFileSync(new URL('../../scripts/lib/article-render-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(src, /renderArticlePages\(\{ rootDir, distDir, section, crossSectionCandidates, onlyArticleIds: ids \}\)/);
  assert.match(src, /crossSectionCandidatesForRender\(/);
});

test('loader waits at most the overall deadline and aborts what is still in flight', async () => {
  let aborted = 0;
  const hanging = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted += 1; reject(new Error('aborted')); });
  });
  const started = Date.now();
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: hanging, timeoutMs: 60 }),
    /scadenza di 60 ms/,
  );
  assert.ok(Date.now() - started < 2000);
  assert.ok(aborted >= 1);
  assert.equal(DEFAULT_LOAD_TIMEOUT_MS, 45_000);
});

test('render helper turns the deadline into a warning and no candidates, and reads the env timeout', async () => {
  resetCrossSectionCandidatesMemo();
  const warnings = [];
  const hanging = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const value = await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES,
    currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', engineUses: true, fetchImpl: hanging,
    env: { CROSS_SECTION_RELATED_TIMEOUT_MS: '40' }, logger: { warn: (m) => warnings.push(m) },
  });
  assert.deepEqual(value, []);
  assert.match(warnings.join('\n'), /scadenza di 40 ms/);
  resetCrossSectionCandidatesMemo();
});

test('at most six requests are in flight at once', async () => {
  const { fetchImpl: inner } = api();
  let inFlight = 0;
  let peak = 0;
  const many = Array.from({ length: 12 }, (_, i) => ({
    section: `canton-${i}`,
    api: { family: null, registry: 'articles.json', slugsKey: 'blog', sitemap: 'sitemap-blog.xml', metaFile: (l) => `meta-${l}.json` },
  }));
  const counted = async (url, init) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try { return await inner(url, init); } finally { inFlight -= 1; }
  };
  await loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'nessuna', sections: [...SECTIONS, ...many], fetchImpl: counted, concurrency: 50 });
  assert.ok(peak <= MAX_CONCURRENT_FETCHES, `peak ${peak}`);
  assert.ok(peak > 1);
});

test('meta and sitemap are bound to the manifest by declared bytes', async () => {
  const { fetchImpl } = api();
  const tampered = async (url, init) => {
    const response = await fetchImpl(url, init);
    if (!url.endsWith('meta-ch-it.json')) return response;
    return { ...response, text: async () => '{"blog.article.zzz.title":"altro"}' };
  };
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: tampered }),
    /meta-ch-it\.json: \d+ byte letti, il manifest ne dichiara \d+/,
  );
});

test('registry and slugs, bound by commit, may be unlisted with one warning; meta and sitemap may not', async () => {
  const { fetchImpl } = api();
  const warnings = [];
  const candidates = await loadPublishedCrossSectionCandidates({ ...ALL_PAGES,
    apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl, logger: { warn: (m) => warnings.push(m) },
  });
  assert.equal(candidates.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /non elencati in manifest\.files/);
  const unlisted = api('c1', 'c1', { files: false });
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: unlisted.fetchImpl, logger: { warn() {} } }),
    /non elencato in manifest\.files/,
  );
});

const swapSitemap = (fetchImpl, text) => async (url, init) => {
  const response = await fetchImpl(url, init);
  return url.endsWith('sitemap-blog-ch.xml') ? { ...response, text: async () => text } : response;
};

test('same length, different content: refused by hash (stale sitemap cannot re-enable an excluded URL)', async () => {
  const { fetchImpl } = api();
  const current = '<urlset><url><loc>https://frontaliereticino.ch/articoli-svizzera/ch-uno/</loc></url></urlset>';
  // Copia precedente: stessa lunghezza in byte, un altro URL (quello escluso dalla release corrente).
  const stale = current.replace('ch-uno', 'ch-due');
  assert.equal(Buffer.byteLength(stale), Buffer.byteLength(current));
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: swapSitemap(fetchImpl, stale) }),
    /sitemap-blog-ch\.xml: SHA-256 .* diverso/,
  );
});

test('manifest without fileHashes (first render after the merge): no candidates, reason in the log', async () => {
  resetCrossSectionCandidatesMemo();
  const { fetchImpl } = api('c1', 'c1', { hashes: false });
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl }),
    /il manifest non pubblica un hash/,
  );
  const warnings = [];
  const value = await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES,
    currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: true, logger: { warn: (m) => warnings.push(m) },
  });
  assert.deepEqual(value, []);
  assert.match(warnings.join('\n'), /nessun candidato.*manifest non pubblica un hash/);
  resetCrossSectionCandidatesMemo();
});

test('a malformed hash is treated as absent', async () => {
  const { fetchImpl } = api();
  const broken = async (url, init) => {
    const response = await fetchImpl(url, init);
    if (!url.endsWith('manifest.json')) return response;
    const manifest = await response.json();
    return { ...response, text: async () => JSON.stringify({ ...manifest, fileHashes: { ...manifest.fileHashes, 'meta-it.json': 'abc' } }) };
  };
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ ...ALL_PAGES, apiBase: 'https://api.test', currentSection: 'svizzera', sections: SECTIONS, fetchImpl: broken }),
    /meta-it\.json: il manifest non pubblica un hash/,
  );
});

test('nothing is downloaded while the engine has no crossSectionCandidates entry point', async () => {
  resetCrossSectionCandidatesMemo();
  const { fetchImpl, fetched } = api();
  assert.deepEqual(await crossSectionCandidatesForRender({ loadOptions: ALL_PAGES,
    currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: () => false,
  }), []);
  assert.equal(fetched.length, 0);
  assert.equal(engineUsesCrossSectionCandidates({ readFile: () => 'export interface X { crossSectionCandidates?: [] }' }), true);
  resetCrossSectionCandidatesMemo();
  assert.equal(engineUsesCrossSectionCandidates({ readFile: () => 'export interface X {}' }), false);
  resetCrossSectionCandidatesMemo();
  assert.equal(engineUsesCrossSectionCandidates({ readFile: () => { throw new Error('ENOENT'); } }), false);
  resetCrossSectionCandidatesMemo();
});

// Sitemap nel formato REALE emesso dal generatore (build-sitemap.mjs), non inventato.
const REAL_SLUGS = { a1: { it: 'uno', en: 'one', de: 'eins', fr: 'un' } };
const REAL_META = { 'blog.article.a1.title': 'Titolo' };
const realCandidates = (section, xml) => buildSectionCandidates({
  name: section,
  registry: [{ id: 'a1', date: '2026-11-20' }],
  slugMap: REAL_SLUGS,
  metaByLocale: { it: meta('it', 'a1', 'Uno'), en: meta('en', 'a1', 'One'), de: meta('de', 'a1', 'Eins'), fr: meta('fr', 'a1', 'Un') },
  indexablePaths: sitemapLocPaths(xml),
  hasLocalePage: () => true,
});
const historical = () => buildSitemap([{ id: 'a1', date: '2026-11-20' }], 'frontaliere', REAL_SLUGS, REAL_META, new Set(), {}, () => true).xml;
const SIT = 'https://frontaliereticino.ch';

test('historical sitemap (one IT <loc>, others as alternates): all four languages are candidates', () => {
  const [c] = realCandidates('frontaliere', historical());
  assert.deepEqual(Object.keys(c.locales).sort(), ['de', 'en', 'fr', 'it']);
  assert.equal(c.locales.de.href, '/de/grenzgaenger-artikel/eins/');
});

test('an alternate missing for one language drops only that language', () => {
  const xml = historical().replace(/ *<xhtml:link rel="alternate" hreflang="de"[^\n]*\n/, '');
  const [c] = realCandidates('frontaliere', xml);
  assert.deepEqual(Object.keys(c.locales).sort(), ['en', 'fr', 'it']);
});

test('an alternate whose hreflang contradicts its path is not collected', () => {
  const xml = historical().replace('hreflang="de" href="' + SIT + '/de/', 'hreflang="de" href="' + SIT + '/fr/');
  const paths = sitemapLocPaths(xml);
  assert.ok(!paths.has('/fr/grenzgaenger-artikel/eins/'));
  assert.ok(!paths.has('/de/grenzgaenger-artikel/eins/'));
  const [c] = realCandidates('frontaliere', xml);
  assert.equal(c.locales.de, undefined);
  // IT with a language prefix is equally incoherent.
  assert.ok(!sitemapLocPaths(historical().replace('hreflang="it" href="' + SIT + '/', 'hreflang="it" href="' + SIT + '/en/')).has('/en/articoli-frontaliere/uno/'));
});

test('a foreign host, x-default-only paths and alternates outside a valid <url> are ignored', () => {
  const foreign = historical().replace('hreflang="en" href="' + SIT, 'hreflang="en" href="https://altro.example');
  assert.ok(![...sitemapLocPaths(foreign)].some((p) => p.startsWith('/en/')));
  const xDefaultOnly = `<urlset><url><loc>${SIT}/articoli-frontaliere/uno/</loc><xhtml:link rel="alternate" hreflang="x-default" href="${SIT}/en/cross-border-articles/one/" /></url></urlset>`;
  assert.deepEqual([...sitemapLocPaths(xDefaultOnly)], ['/articoli-frontaliere/uno/']);
  const orphan = `<urlset><xhtml:link rel="alternate" hreflang="en" href="${SIT}/en/cross-border-articles/one/" /><url><loc>https://altro.example/x/</loc><xhtml:link rel="alternate" hreflang="en" href="${SIT}/en/cross-border-articles/two/" /></url></urlset>`;
  assert.equal(sitemapLocPaths(orphan).size, 0);
});

test('a localized candidate needs ITS OWN path in the sitemap, not only the Italian loc', () => {
  const onlyIt = `<urlset><url><loc>${SIT}/articoli-frontaliere/uno/</loc></url></urlset>`;
  const [c] = realCandidates('frontaliere', onlyIt);
  assert.deepEqual(Object.keys(c.locales), ['it']);
});

test('cantonal (family) sitemap, one <loc> per language, is unchanged', () => {
  const { xml } = buildFamilySectionSitemap({
    section: 'canton-ti', entries: [{ id: 'a1', date: '2026-11-20' }], slugMap: REAL_SLUGS, meta: REAL_META, pageSize: 12, hasLocalePage: () => true,
  });
  const [c] = realCandidates('canton-ti', xml);
  assert.deepEqual(Object.keys(c.locales).sort(), ['de', 'en', 'fr', 'it']);
  for (const [locale, { href }] of Object.entries(c.locales)) assert.ok(href.startsWith(SECTION_PATHS['canton-ti'][locale]));
});
