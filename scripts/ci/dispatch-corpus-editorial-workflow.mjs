import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';
import { corpusRepository } from '../lib/corpus-repository.mjs';

const REPOSITORY = corpusRepository();

export async function dispatchEditorialWorkflow({ repository, workflow, payload },
  { fetchImpl = fetch, readPat = readCorpusGitHubPat } = {}) {
  if (repository !== REPOSITORY || !/^generate-article(?:-[a-z0-9-]+)?\.yml$/u.test(workflow ?? '')
    || payload?.ref !== 'main') {
    throw new Error('Editorial dispatch target unavailable');
  }

  const token = await readPat();
  const response = await fetchImpl(
    `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${workflow}/dispatches`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
  );
  return response.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const status = await dispatchEditorialWorkflow({
      repository: process.env.REPO,
      workflow: process.env.CALLER_WORKFLOW,
      payload: JSON.parse(readFileSync(0, 'utf8')),
    });
    console.log(status);
  } catch {
    console.error('Editorial dispatch unavailable');
    process.exitCode = 1;
  }
}
