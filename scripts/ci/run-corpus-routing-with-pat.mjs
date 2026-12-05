import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readCorpusGitHubPat } from '../../generator/scripts/lib/corpus-github-pat.mjs';

const RESTORED_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';

const REGISTRATION_REF = 'refs/heads/codex-consolato-canton-editorial-registration';

function isRestoredFixerEvent(env) {
  return env.GITHUB_REF === REGISTRATION_REF
    && env.GITHUB_EVENT_NAME === 'issues'
    && env.GITHUB_WORKFLOW_REF === `${RESTORED_REPOSITORY}/.github/workflows/issue-fix.yml@${REGISTRATION_REF}`;
}

export function canRouteRestoredCorpus(env) {
  if (env.GITHUB_REPOSITORY !== RESTORED_REPOSITORY) return false;
  if (env.GITHUB_REF === 'refs/heads/main') return true;
  if (env.GITHUB_REF !== REGISTRATION_REF) return false;
  if (isRestoredFixerEvent(env)) return true;

  const prefix = `${RESTORED_REPOSITORY}/.github/workflows/`;
  if (env.GITHUB_WORKFLOW_REF === `${prefix}issue-decompose.yml@${REGISTRATION_REF}`) {
    return env.GITHUB_EVENT_NAME === 'issues';
  }
  return env.GITHUB_WORKFLOW_REF === `${prefix}followup-drainer.yml@${REGISTRATION_REF}`
    && ['issues', 'workflow_run'].includes(env.GITHUB_EVENT_NAME);
}

export async function readCorpusRoutingPat({ env = process.env, readPat = readCorpusGitHubPat } = {}) {
  if (!canRouteRestoredCorpus(env)) throw new Error('Corpus routing requires an authorized restored corpus workflow');
  if (!env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN) throw new Error('Federated corpus credential unavailable');
  return readPat(env);
}

export async function runCorpusRoutingWithPat(script, {
  env = process.env,
  readPat = readCorpusGitHubPat,
  spawnImpl = spawn,
  agentStep = false,
} = {}) {
  // The former corpus account (suspended 2026-11-29) had a legacy branch here
  // keyed on its repository name and its own PAT: Actions always sets
  // GITHUB_REPOSITORY to the repository that runs the job, so on this repo it
  // could never be taken. Only the restored corpus routes.
  if (!script || !canRouteRestoredCorpus(env)) {
    throw new Error('Corpus routing requires an authorized restored corpus workflow');
  }

  // Keep the installation-token fallback available when federation or Remote
  // Config fails. Steps that require the restored owner authenticate explicitly.
  const token = await readCorpusRoutingPat({ env, readPat }).catch(() => '');
  const childEnv = {
    ...env,
    CORPUS_RUNTIME_PAT: token,
    CORPUS_ROUTING_NODE: process.execPath,
  };
  delete childEnv.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN;
  const bashOptions = ['--noprofile', '--norc', '-e'];
  if (agentStep) bashOptions.push('-o', 'pipefail');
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
    if (process.argv[2] === '--verify-fixer-context') {
      const env = process.env;
      process.exitCode = env.GITHUB_REPOSITORY === RESTORED_REPOSITORY
        && (env.GITHUB_REF === 'refs/heads/main' || isRestoredFixerEvent(env)) ? 0 : 1;
    } else {
      const agentStep = process.argv[2] === '--agent-step';
      process.exitCode = await runCorpusRoutingWithPat(process.argv[agentStep ? 3 : 2], { agentStep });
    }
  } catch {
    console.error('Corpus routing shell unavailable');
    process.exitCode = 1;
  }
}
