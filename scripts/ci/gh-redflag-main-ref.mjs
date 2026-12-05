#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REDFLAG_FIXER_WORKFLOW = 'pr-redflag-fixer.yml';
export const REDFLAG_FIXER_TRUSTED_REF = 'main';

/**
 * `orphan-pr-custodian.mjs` is mirrored byte-for-byte with the site and passes
 * the PR head as `--ref`. This corpus-only CLI adapter keeps that script intact
 * while running the WIF-protected fixer workflow from its trusted `main` ref.
 * The fixer receives only the PR number and resolves/checks out the current PR
 * head itself.
 */
export function rewritePrRedflagDispatchArgs(args) {
  const input = Array.isArray(args) ? args.map(String) : [];
  if (input[0] !== 'workflow' || input[1] !== 'run' || input[2] !== REDFLAG_FIXER_WORKFLOW) {
    return input;
  }

  const forwarded = [];
  for (let index = 3; index < input.length; index += 1) {
    const arg = input[index];
    if (arg === '--ref') {
      if (index + 1 >= input.length) throw new Error('gh workflow run --ref richiede un valore');
      index += 1;
      continue;
    }
    if (arg.startsWith('--ref=')) continue;
    forwarded.push(arg);
  }

  return [
    'workflow', 'run', REDFLAG_FIXER_WORKFLOW,
    '--ref', REDFLAG_FIXER_TRUSTED_REF,
    ...forwarded,
  ];
}

function isDirectRun() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const trustedGh = String(process.env.TRUSTED_GH_BASE_BIN || '').trim();
  if (!trustedGh.startsWith('/') || trustedGh.includes('\0')) {
    process.stderr.write('TRUSTED_GH_BASE_BIN mancante o non assoluto\n');
    process.exit(2);
  }

  let args;
  try {
    args = rewritePrRedflagDispatchArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${String(error.message || error)}\n`);
    process.exit(2);
  }

  const result = spawnSync(trustedGh, args, {
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    process.stderr.write(`trusted gh wrapper failed: ${String(result.error.message || result.error)}\n`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
