import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, attr, buildLookups, classifyInternal, extractContentLinks, extractHead,
  seededSample, sharedKeywords, summarizeM7,
} from '../../scripts/ci/measure-seo-link-baseline.mjs';

const articles = [
  { key: 'frontaliere:a', id: 'a', section: 'frontaliere', publishedDate: '2026-11-10', slugs: { it: 'a-it', en: 'a-en', de: 'a-de', fr: 'a-fr' } },
  { key: 'canton-ti:b', id: 'b', section: 'canton-ti', publishedDate: '2026-11-12', slugs: { it: 'b-it', en: 'b-en', de: 'b-de', fr: 'b-fr' } },
];

test('attr legge attributi con virgolette e senza', () => {
  assert.equal(attr('<link rel=canonical href=https://x.ch/a/>', 'href'), 'https://x.ch/a/');
  assert.equal(attr('<a href="/x/" rel="author">', 'rel'), 'author');
});

test('extractHead trova il canonical non quotato', () => {
  assert.equal(extractHead('<link rel=canonical href="https://frontaliereticino.ch/x/">').canonical, 'https://frontaliereticino.ch/x/');
});

test('extractContentLinks separa corpo, correlati e boilerplate ed esclude nav', () => {
  const html = '<article><p><a href="/lavoro-ticino-infermiere/">infermiere</a></p>'
    + '<aside class="article-transparency"><a href="/metodologia/">m</a></aside>'
    + '<section class="x" data-article-related="true"><ul><li><a href="/articoli-frontaliere/a-it/">A</a></li></ul></section>'
    + '<nav><a href="/chi-siamo/">x</a></nav></article>';
  const links = extractContentLinks(html);
  assert.deepEqual(links.map((l) => [l.zone, l.href]).sort(), [['body', '/lavoro-ticino-infermiere/'], ['boilerplate', '/metodologia/'], ['related', '/articoli-frontaliere/a-it/']]);
});

test('classifyInternal distingue articoli, hub, lavoro e pagine del sito', () => {
  const lookups = buildLookups(articles);
  const ctx = { selfPath: '/articoli-frontaliere/zz/', selfSection: 'frontaliere' };
  assert.equal(classifyInternal('/articoli-frontaliere/a-it/', ctx, lookups).kind, 'article-same-section');
  const cross = classifyInternal('/articoli-ticino/b-it/', ctx, lookups);
  assert.equal(cross.kind, 'article-other-section');
  assert.equal(cross.crossType, 'canton');
  assert.equal(classifyInternal('/articoli-frontaliere/argomenti/tasse-e-imposte/', ctx, lookups).kind, 'hub');
  assert.equal(classifyInternal('/lavoro-ticino-infermiere/', ctx, lookups).kind, 'job');
  assert.equal(classifyInternal('/cerca-lavoro-ticino/', ctx, lookups).kind, 'job');
  assert.equal(classifyInternal('/calcola-stipendio/', ctx, lookups).kind, 'site');
  assert.equal(classifyInternal('/en/cross-border-articles/a-en/', ctx, lookups).kind, 'article-same-section');
});

test('sharedKeywords ignora i termini generici e confronta per radice', () => {
  assert.deepEqual(sharedKeywords('Calcola lo stipendio netto', 'Stipendio netto frontaliere 2026').specific.sort(), ['netto', 'stipendio']);
  assert.deepEqual(sharedKeywords('frontalieri', 'frontaliere in Ticino').specific, []);
});

test('seededSample è deterministico e rispetta il tetto', () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  assert.deepEqual(seededSample(items, 30, 's'), seededSample(items, 30, 's'));
  assert.equal(seededSample(items, 30, 's').length, 30);
  assert.equal(seededSample(items.slice(0, 5), 30, 's').length, 5);
});

test('summarizeM7 calcola quota a 7 giorni e finestra completa', () => {
  const rowsBySection = { frontaliere: [
    { articleKey: 'frontaliere:a', date: '2026-11-12', clicks: 1, impressions: 10, position: 5 },
    { articleKey: 'frontaliere:a', date: '2026-11-13', clicks: 0, impressions: 30, position: 9 },
  ] };
  const out = summarizeM7({ registry: articles, rowsBySection, sections: ['frontaliere'], windowFrom: '2026-11-01', windowTo: '2026-11-27', pubFrom: '2026-10-30', pubTo: '2026-11-20', dataThrough: '2026-11-26' });
  const s = out.frontaliere;
  assert.equal(s.total.clicks, 1);
  assert.equal(s.total.impressions, 40);
  assert.equal(s.total.position, 8);
  assert.equal(s.newArticlesCohort.share, 1);
  assert.equal(s.daily.at(-1).clicks, null);
  assert.equal(addDays('2026-11-27', -28), '2026-10-30');
});
