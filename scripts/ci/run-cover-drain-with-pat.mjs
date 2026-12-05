import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';
import { corpusRepository } from '../lib/corpus-repository.mjs';

const REPOSITORY = corpusRepository();
const WORKFLOW = `${REPOSITORY}/.github/workflows/regenerate-queued-covers.yml`;
const TRUSTED_REFS = new Set([
  'refs/heads/main',
  'refs/heads/codex-consolato-canton-editorial-registration',
]);
const TRUSTED_EVENTS = new Set(['schedule', 'workflow_run', 'workflow_dispatch']);

export async function runCoverDrainWithPat(script, {
  env = process.env,
  readPat = readCorpusGitHubPat,
  spawnImpl = spawn,
} = {}) {
  const ref = env.GITHUB_REF;
  if (!script || env.GITHUB_REPOSITORY !== REPOSITORY || !TRUSTED_REFS.has(ref)
    || env.GITHUB_WORKFLOW_REF !== `${WORKFLOW}@${ref}` || !TRUSTED_EVENTS.has(env.GITHUB_EVENT_NAME)
    || !env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN) {
    throw new Error('Cover drain requires the federated corpus workflow');
  }

  const token = await readPat(env);
  if (!token) throw new Error('Corpus PAT unavailable for the cover drain');
  const childEnv = { ...env, CORPUS_RUNTIME_PAT: token };
  delete childEnv.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN;
  const child = spawnImpl('bash', ['--noprofile', '--norc', '-e', script], {
    env: childEnv,
    stdio: 'inherit',
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runCoverDrainWithPat(process.argv[2]);
  } catch {
    console.error('::error::Federated server Remote Config authentication unavailable for the cover drain');
    process.exitCode = 1;
  }
}
