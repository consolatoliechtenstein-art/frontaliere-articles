#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isCoverDrainCommit } from './cover-drain-commit.mjs';

export const COVER_DRAIN_UPSTREAM_PATHS = Object.freeze({
  watchdog: '.github/workflows/generation-health-watchdog.yml',
  generator: '.github/workflows/generate-article.yml',
});

const PRODUCTION_CLOCK_RUN_NAME_RE = /^\[dispatch-source-key=auto-scan\] \[dispatch-mode=production\] \[loop-clock corpus-generation-slot-(frontaliere|svizzera)@[^\]]+\] \[generation-slot generate-article\/(frontaliere|svizzera)\/[^\]]+\] Generate Blog Article$/u;

function decision(shouldDrain, message) {
  return { shouldDrain, message };
}

/** Resolve only the upstream wake-up policy; queue age remains in the workflow. */
export function resolveCoverDrainTrigger({
  eventName,
  workflowPath,
  conclusion,
  upstreamEvent,
  runName,
  headCommitMessage,
} = {}) {
  if (eventName !== 'workflow_run') {
    return decision(true, 'regular schedule or manual dispatch: cover drain enabled');
  }

  if (conclusion !== 'success') {
    return decision(
      false,
      `upstream ${workflowPath || 'unknown'} conclusion is ${conclusion || 'unknown'}: cover drain deferred to the next backstop`,
    );
  }

  if (workflowPath === COVER_DRAIN_UPSTREAM_PATHS.watchdog) {
    return upstreamEvent === 'schedule'
      ? decision(true, 'scheduled generation health watchdog completion: cover drain enabled')
      : decision(false, `watchdog event is ${upstreamEvent || 'unknown'}: cover drain deferred to the next backstop`);
  }

  if (workflowPath === COVER_DRAIN_UPSTREAM_PATHS.generator) {
    switch (upstreamEvent) {
      case 'push':
        return isCoverDrainCommit(headCommitMessage)
          ? decision(false, 'generator push came from this cover drain: cover drain deferred to the next backstop')
          : decision(true, 'generator push completion: cover drain enabled');
      case 'schedule':
        return decision(true, 'scheduled generator completion: cover drain enabled');
      case 'workflow_dispatch':
        return PRODUCTION_CLOCK_RUN_NAME_RE.test(String(runName || ''))
          ? decision(true, 'generator production clock dispatch: cover drain enabled')
          : decision(false, 'generator dispatch is outside the production clock: cover drain deferred');
      default:
        return decision(false, `generator event is ${upstreamEvent || 'unknown'}: cover drain deferred to the next backstop`);
    }
  }

  return decision(false, `upstream workflow is ${workflowPath || 'unknown'}: cover drain deferred to the next backstop`);
}

function main() {
  const result = resolveCoverDrainTrigger({
    eventName: process.env.EVENT_NAME,
    workflowPath: process.env.UPSTREAM_WORKFLOW_PATH,
    conclusion: process.env.UPSTREAM_CONCLUSION,
    upstreamEvent: process.env.UPSTREAM_EVENT,
    runName: process.env.UPSTREAM_RUN_NAME,
    headCommitMessage: process.env.UPSTREAM_HEAD_COMMIT_MESSAGE,
  });
  console.error(result.message);
  process.stdout.write(`${result.shouldDrain}\n`);
}

if ((() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})()) {
  try {
    main();
  } catch (error) {
    console.error(`cover-drain-trigger: ${error?.message ?? error}`);
    process.exit(1);
  }
}
