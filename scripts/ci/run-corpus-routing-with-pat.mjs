import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';

const RESTORED_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';
const LEGACY_REPOSITORY = 'nanakokyobashi-rgb/frontaliere-articles';

function onRestoredMain(env) {
  return env.GITHUB_REPOSITORY === RESTORED_REPOSITORY && env.GITHUB_REF === 'refs/heads/main';
}

export async function readCorpusRoutingPat({ env = process.env, readPat = readCorpusGitHubPat } = {}) {
  if (!onRestoredMain(env)) throw new Error('Corpus routing requires the restored repository on main');
  if (!env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN) throw new Error('Federated corpus credential unavailable');
  return readPat(env);
}

export async function runCorpusRoutingWithPat(script, {
  env = process.env,
  readPat = readCorpusGitHubPat,
  spawnImpl = spawn,
  allowLegacy = false,
} = {}) {
  const legacy = allowLegacy && env.GITHUB_REPOSITORY === LEGACY_REPOSITORY;
  if (!script || (!legacy && !onRestoredMain(env))) {
    throw new Error('Corpus routing requires the restored repository on main');
  }

  // Keep the installation-token fallback available when federation or Remote
  // Config fails. Steps that require the restored owner authenticate explicitly.
  const token = legacy
    ? env.GITHUB_PAT_NANAKO || ''
    : await readCorpusRoutingPat({ env, readPat }).catch(() => '');
  const childEnv = { ...env, CORPUS_RUNTIME_PAT: token };
  delete childEnv.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN;
  if (!legacy) delete childEnv.GITHUB_PAT_NANAKO;
  const bashOptions = ['--noprofile', '--norc', '-e'];
  if (allowLegacy) bashOptions.push('-o', 'pipefail');
  const child = spawnImpl('bash', [...bashOptions, script], {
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
    const allowLegacy = process.argv[2] === '--agent-step';
    process.exitCode = await runCorpusRoutingWithPat(process.argv[allowLegacy ? 3 : 2], { allowLegacy });
  } catch {
    console.error('Corpus routing shell unavailable');
    process.exitCode = 1;
  }
}
