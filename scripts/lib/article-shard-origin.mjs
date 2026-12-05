import { readFileSync } from 'node:fs';
import { corpusOwner } from './corpus-repository.mjs';

const owners = JSON.parse(readFileSync(new URL('./section-shard-owners.json', import.meta.url), 'utf8'));

// Keep origin routing in parity with shard_article_origin_url in the Bash
// publisher. The owner map also supports the historical custom-domain shards.
export function articleShardOriginUrl(shard, locale, relativePath) {
  const owner = owners[shard];
  const projectPages = owner === corpusOwner()
    && (shard === 'articolifrontaliere' || shard === 'articolisvizzera');
  const root = projectPages
    ? `https://${owner}.github.io/frontaliere-${shard}-${locale}/`
    : `https://origin-${shard}-${locale}.frontaliereticino.ch/`;
  return new URL(relativePath, root).href;
}
