import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';

export async function runCorpusRoutingWithPat(script, {
  env = process.env,
  readPat = readCorpusGitHubPat,
  spawnImpl = spawn,
} = {}) {
  if (!script || env.GITHUB_REPOSITORY !== 'consolatoliechtenstein-art/frontaliere-articles'
    || env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Corpus routing requires the restored repository on main');
  }

  // Keep the installation-token fallback and token-down alert available when
  // federation or Remote Config fails. Routing mutations still require the PAT.
  const token = env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN
    ? await readPat(env).catch(() => '')
    : '';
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
    process.exitCode = await runCorpusRoutingWithPat(process.argv[2]);
  } catch {
    console.error('Corpus routing shell unavailable');
    process.exitCode = 1;
  }
}
