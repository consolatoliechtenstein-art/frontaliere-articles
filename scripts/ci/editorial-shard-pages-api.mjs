import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';
import { corpusOwner } from '../lib/corpus-repository.mjs';

export const EDITORIAL_REPO = new RegExp(
  `^${corpusOwner().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/frontaliere-articoli(?:frontaliere|svizzera)-(?:it|en|de|fr)$`,
  'u',
);

export async function readFederatedPat() {
  // ADC obtains a fresh access token if needed during long publishes. The
  // GitHub token remains in this process and only reaches the HTTPS request.
  const { applicationDefault } = await import('firebase-admin/app');
  const { access_token: accessToken } = await applicationDefault().getAccessToken();
  return readCorpusGitHubPat({
    CORPUS_REMOTE_CONFIG_PROJECT_ID: process.env.CORPUS_REMOTE_CONFIG_PROJECT_ID,
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: accessToken,
  });
}

export async function editorialShardPagesRequest(action, repository, {
  readPat = readFederatedPat, fetchImpl = fetch, timeoutMs = 20_000,
} = {}) {
  if (!EDITORIAL_REPO.test(repository)) throw new Error('Unexpected editorial shard repository');
  if (!['latest', 'probe', 'rebuild'].includes(action)) throw new Error('Unexpected Pages operation');

  const token = await readPat();
  const url = action === 'probe'
    ? `https://github.com/${repository}.git/info/refs?service=git-receive-pack`
    : `https://api.github.com/repos/${repository}/pages/builds${action === 'latest' ? '/latest' : ''}`;
  const response = await fetchImpl(url, {
    method: action === 'rebuild' ? 'POST' : 'GET',
    headers: {
      Authorization: action === 'probe'
        ? `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
        : `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (action !== 'latest') {
    await response.body?.cancel();
    return response.status;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Pages build unavailable');
  }

  const body = await response.json();
  const commit = typeof body.commit === 'string' ? body.commit : body.commit?.sha ?? body.sha;
  const status = ['built', 'building', 'queued', 'errored'].includes(body.status) ? body.status : 'unknown';
  return { status, commit: /^[0-9a-f]{40}$/u.test(commit ?? '') ? commit : '' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const timeoutSeconds = Number(process.argv[4] ?? 20);
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 20) throw new Error('Invalid timeout');
    const result = await editorialShardPagesRequest(process.argv[2], process.argv[3], { timeoutMs: timeoutSeconds * 1000 });
    console.log(JSON.stringify(result));
  } catch {
    console.error('Editorial shard Pages request unavailable');
    process.exitCode = 1;
  }
}
