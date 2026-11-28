import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

const api = (commit = 'c1', slugsCommit = commit, { files: declared = true } = {}) => {
  const sec = section();
  const files = {
    'manifest.json': { commit },
    'slugs.json': { commit: slugsCommit, blog: sec.slugMap, swiss: { s1: { it: 'ch-uno', en: 'ch-one', de: 'ch-eins', fr: 'ch-un' } }, fallbackReasons: {} },
    'articles.json': [{ id: 'a1', date: '2026-11-20', commit }, { id: 'a2', date: '2026-11-21', commit }, { id: 'old', commit: 'zzz' }],
    'swiss-articles.json': [{ id: 's1', date: '2026-11-22', commit }],
    'sitemap-blog.xml': '<loc>https://frontaliereticino.ch/articoli-frontaliere/uno/</loc>',
    'sitemap-blog-ch.xml': '<loc>https://frontaliereticino.ch/articoli-svizzera/ch-uno/</loc>',
  };
  for (const loc of ['it', 'en', 'de', 'fr']) {
    files[`meta-${loc}.json`] = sec.metaByLocale[loc];
    files[`meta-ch-${loc}.json`] = meta(loc, 's1', 'Svizzera');
  }
  // manifest.files dichiara i byte di meta e sitemap, come fa build-api.mjs.
  if (declared) {
    files['manifest.json'] = { commit, files: Object.fromEntries(Object.entries(files)
      .filter(([name]) => name.startsWith('meta-') || name.startsWith('sitemap-'))
      .map(([name, value]) => [name, Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8')])) };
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
  const candidates = await loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test/', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl });
  assert.deepEqual(candidates.map((c) => `${c.section}:${c.articleId}`), ['svizzera:s1']);
  assert.ok(fetched.every((url) => url.startsWith('https://api.test/')));
  assert.ok(!fetched.some((url) => url.includes('articles.json') && !url.includes('swiss')));
  const fromChSide = await loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test', currentSection: 'svizzera', sections: SECTIONS, fetchImpl });
  // `old` belongs to another commit and a2 is not in the sitemap: only a1 qualifies.
  assert.deepEqual(fromChSide.map((c) => c.articleId), ['a1']);
});

test('documents of different commits are refused', async () => {
  const { fetchImpl } = api('c1', 'c2');
  await assert.rejects(
    loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl }),
    /commit/,
  );
});

test('render helper is fail-open, honours the kill switch and loads once', async () => {
  resetCrossSectionCandidatesMemo();
  const warnings = [];
  const failing = async () => ({ ok: false, status: 503 });
  const value = await crossSectionCandidatesForRender({
    currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, logger: { warn: (m) => warnings.push(m) }, fetchImpl: failing, engineUses: true,
  });
  assert.deepEqual(value, []);
  assert.equal(warnings.length, 1);
  resetCrossSectionCandidatesMemo();
  const { fetchImpl, fetched } = api();
  assert.deepEqual(await crossSectionCandidatesForRender({ currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: { CROSS_SECTION_RELATED: '0' }, fetchImpl, engineUses: true }), []);
  assert.equal(fetched.length, 0);
  const first = await crossSectionCandidatesForRender({ currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: true, logger: { warn() {} } });
  const count = fetched.length;
  assert.equal(await crossSectionCandidatesForRender({ currentSection: 'frontaliere', sections: SECTIONS, apiBase: 'https://api.test', env: {}, fetchImpl, engineUses: true }), first);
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
    loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: hanging, timeoutMs: 60 }),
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
  const value = await crossSectionCandidatesForRender({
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
  await loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test', currentSection: 'nessuna', sections: [...SECTIONS, ...many], fetchImpl: counted, concurrency: 50 });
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
    loadPublishedCrossSectionCandidates({ apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl: tampered }),
    /meta-ch-it\.json: \d+ byte letti, il manifest ne dichiara \d+/,
  );
});

test('a manifest that does not list a document is accepted with one warning', async () => {
  const { fetchImpl } = api('c1', 'c1', { files: false });
  const warnings = [];
  const candidates = await loadPublishedCrossSectionCandidates({
    apiBase: 'https://api.test', currentSection: 'frontaliere', sections: SECTIONS, fetchImpl, logger: { warn: (m) => warnings.push(m) },
  });
  assert.equal(candidates.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /non elencati in manifest\.files/);
});

test('nothing is downloaded while the engine has no crossSectionCandidates entry point', async () => {
  resetCrossSectionCandidatesMemo();
  const { fetchImpl, fetched } = api();
  assert.deepEqual(await crossSectionCandidatesForRender({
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
