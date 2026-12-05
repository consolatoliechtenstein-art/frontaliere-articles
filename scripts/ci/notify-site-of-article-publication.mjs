import { pathToFileURL } from 'node:url';
import { readSitePublisherGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';
import { corpusRepository } from '../lib/corpus-repository.mjs';

const CORPUS = corpusRepository();
const SITE_DISPATCH = 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/dispatches';

export async function notifySiteOfArticlePublication(env = process.env, {
  readPat = readSitePublisherGitHubPat,
  fetchImpl = fetch,
} = {}) {
  const source = env.PUBLISH_API_SOURCE_COMMIT || env.PUBLISHED_SOURCE_COMMIT;
  if (env.GITHUB_REPOSITORY !== CORPUS || env.GITHUB_REF_NAME !== 'main'
    || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_RUN_ATTEMPT !== '1'
    || !/^[0-9a-f]{40}$/u.test(source ?? '') || source !== env.GITHUB_SHA
    || !/^[1-9][0-9]{0,20}$/u.test(env.GITHUB_RUN_ID ?? '')) return null;

  const token = await readPat(env);
  const response = await fetchImpl(SITE_DISPATCH, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      event_type: 'articles-published',
      client_payload: {
        schema_version: 1,
        source_repository: CORPUS,
        source_workflow: 'Publish article data API',
        source_workflow_path: '.github/workflows/publish-api.yml',
        source_run_id: env.GITHUB_RUN_ID,
        source_run_attempt: '1',
        source_sha: source,
        source_branch: 'main',
        source_event: 'push',
      },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  return response.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const status = await notifySiteOfArticlePublication();
    if (status === null) console.log('Publish provenance does not match the triggering run; scheduled sync remains active.');
    else if (status === 204) console.log('Article publication dispatched to the site (HTTP 204).');
    else console.warn(`::warning::Article publication dispatch HTTP ${status}; scheduled sync remains active.`);
  } catch {
    console.warn('::warning::Article publication dispatch unavailable; scheduled sync remains active.');
  }
}
