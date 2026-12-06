import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attachTrendEvidenceToCandidates,
  MIN_TREND_EVIDENCE_SIMILARITY,
} from '../scripts/lib/discovery/trend-evidence-attribution.mjs';
import { headlineSimilarity } from '../scripts/lib/pending-article-translations.mjs';

test('links the current Trends and Google News producer shapes into one attributed candidate', () => {
  const trend = {
    headline: 'permesso g frontalieri',
    url: null,
    source: 'trends',
    meta: { score: 48, rawScore: 120, geo: 'CH' },
  };
  const news = {
    headline: 'Permesso G frontalieri, novità sul rientro',
    url: 'https://news.google.com/rss/articles/example',
    source: 'news',
    meta: {
      sourceUrl: 'https://news.google.com/rss/articles/example',
      sourceName: 'Tio',
      publisherHost: 'tio.ch',
      pubDate: '2026-11-03T10:00:00Z',
    },
  };
  const similarity = (signal, evidence) =>
    signal === trend.headline && evidence === news.headline ? 0.9 : 0;

  const [linkedTrend] = attachTrendEvidenceToCandidates([trend, news], similarity);

  assert.equal(linkedTrend.source, 'trends');
  assert.equal(linkedTrend.url, news.url);
  assert.equal(linkedTrend.meta.signalProvider, 'google-trends');
  assert.equal(linkedTrend.meta.signalHeadline, trend.headline);
  assert.equal(linkedTrend.meta.evidenceProvider, 'google-news-rss');
  assert.equal(linkedTrend.meta.evidenceUrl, news.meta.sourceUrl);
  assert.equal(linkedTrend.meta.evidenceHeadline, news.headline);
  assert.equal(linkedTrend.meta.evidencePublisher, news.meta.sourceName);
  assert.equal(linkedTrend.meta.evidencePublishedAt, news.meta.pubDate);
  assert.equal(linkedTrend.meta.publisherHost, news.meta.publisherHost);
  assert.equal(trend.url, null, 'the source candidate stays immutable');
});

test('does not attach Google News evidence below the similarity threshold', () => {
  const trend = { headline: 'trend query', url: null, source: 'trends', meta: {} };
  const news = {
    headline: 'unrelated news item',
    url: 'https://news.google.com/rss/articles/example',
    source: 'news',
    meta: { sourceUrl: 'https://news.google.com/rss/articles/example' },
  };
  const result = attachTrendEvidenceToCandidates(
    [trend, news],
    () => MIN_TREND_EVIDENCE_SIMILARITY - 0.01,
  );

  assert.strictEqual(result[0], trend);
  assert.equal(result[0].url, null);
});

test('does not attach matching evidence unless its URL is HTTPS', () => {
  const trend = { headline: 'trend query', url: null, source: 'trends', meta: {} };
  const news = {
    headline: 'trend query',
    url: 'http://news.google.com/rss/articles/example',
    source: 'news',
    meta: { sourceUrl: 'http://news.google.com/rss/articles/example' },
  };
  const result = attachTrendEvidenceToCandidates([trend, news], () => 1);

  assert.strictEqual(result[0], trend);
  assert.equal(result[0].url, null);
});

test('requires an explicit headline similarity function', () => {
  assert.throws(
    () => attachTrendEvidenceToCandidates([], null),
    /headlineSimilarity must be a function/u,
  );
});

// Stessa forma di `trendSignalSimilarity` di create-article.mjs.
const trendSimilarity = (signal, evidence, options = {}) =>
  headlineSimilarity(signal, evidence, { minContainmentTokens: 0, sources: options.sources || [] });

function rssNews(headline, sourceName = 'Testata X') {
  return {
    headline,
    url: 'https://news.google.com/rss/articles/abc',
    source: 'news',
    meta: { sourceUrl: 'https://news.google.com/rss/articles/abc', sourceName },
  };
}

test('keeps the evidence URL when the RSS title carries a known " - Testata" suffix', () => {
  const signal = 'valico Chiasso aperto notte lavori traffico deviazioni camion';
  const rss = 'Valico Chiasso aperto notte lavori - Gazzetta Ticino Online';
  // Senza testata nota il suffisso resta nel confronto e il match parziale cade sotto soglia.
  assert.ok(headlineSimilarity(signal, rss, { minContainmentTokens: 0 }) < MIN_TREND_EVIDENCE_SIMILARITY);
  const trend = { headline: signal, url: null, source: 'trends', meta: {} };
  const news = rssNews(rss, 'Gazzetta Ticino Online');
  const [linked] = attachTrendEvidenceToCandidates([trend, news], trendSimilarity);
  assert.equal(linked.url, news.url);
  assert.equal(linked.meta.evidenceUrl, news.url);
});

test('two different titles sharing the same publisher stay below the threshold', () => {
  const trend = { headline: 'Nuovo valico doganale Chiasso aperto', url: null, source: 'trends', meta: {} };
  const news = rssNews('Ospedale Lugano inaugura reparto cardiologia - Testata X');
  const [result] = attachTrendEvidenceToCandidates([trend, news], trendSimilarity);
  assert.strictEqual(result, trend);
  assert.equal(result.url, null);
});
