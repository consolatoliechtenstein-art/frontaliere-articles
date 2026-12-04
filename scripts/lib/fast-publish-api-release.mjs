import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  apiInputChangedInRange,
  latestApiInputCommit,
} from './publish-api-input-range.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FULL_GIT_SHA_RE = /^[a-f0-9]{40,64}$/iu;

function gitIsAncestor(ancestor, descendant) {
  try {
    execFileSync('git', ['-C', ROOT_DIR, 'merge-base', '--is-ancestor', ancestor, descendant], { stdio: 'ignore' });
    return true;
  } catch (error) {
    if (error?.status === 1) return false;
    throw error;
  }
}

export function resolveStaleReplayApiReleaseCommit(
  currentMainCommit,
  staleApiReleaseCommit,
  {
    latestApiInputCommitImpl = latestApiInputCommit,
    isAncestorImpl = gitIsAncestor,
  } = {},
) {
  const currentMain = String(currentMainCommit ?? '').trim();
  const staleRelease = String(staleApiReleaseCommit ?? '').trim();
  if (!FULL_GIT_SHA_RE.test(currentMain)) throw new Error(`HEAD corrente di main non valida: ${currentMain}`);
  if (!FULL_GIT_SHA_RE.test(staleRelease)) throw new Error(`release API stantia non valida: ${staleRelease}`);
  const latestInput = latestApiInputCommitImpl(currentMain);
  if (!latestInput) return staleRelease;
  return isAncestorImpl(latestInput, staleRelease) ? staleRelease : currentMain;
}

export class FastPublishApiAdvancedError extends Error {
  constructor(publisherCommit, apiCommit) {
    super(`FAST_PUBLISH_API_ADVANCED publisher=${publisherCommit} api=${apiCommit}`);
    this.name = 'FastPublishApiAdvancedError';
    this.code = 'FAST_PUBLISH_API_ADVANCED';
    this.publisherCommit = publisherCommit;
    this.apiCommit = apiCommit;
  }
}

/** Resolve the verified API release that can safely back this section render. */
export async function resolvePublishedReleaseCommit(
  publisherCommit,
  {
    apiReleaseCommitImpl,
    apiReleaseCommitOverride = null,
    latestApiInputCommitImpl = latestApiInputCommit,
    currentPushApiInputImpl = apiInputChangedInRange,
    pushBefore = null,
    pushAfter = publisherCommit,
    isAncestorImpl = gitIsAncestor,
    fetchImpl = fetch,
  } = {},
) {
  if (!publisherCommit) return publisherCommit;
  if (typeof apiReleaseCommitImpl !== 'function') {
    throw new Error('lettura del commit API non configurata');
  }
  const override = String(apiReleaseCommitOverride ?? '').trim();
  if (override && !FULL_GIT_SHA_RE.test(override)) {
    throw new Error(`commit API esplicito non valido: ${override}`);
  }
  const apiCommit = await apiReleaseCommitImpl({ fetchImpl });
  // A newer manifest is acceptable only when it descends from the propagated
  // release. If it has also advanced past this publisher, the typed handoff
  // below lets the runner recover on a matching source/API pair; unrelated or
  // unverifiable revisions remain blocked.
  if (typeof apiCommit !== 'string' || !apiCommit.trim()) {
    throw new Error('commit API pubblicato assente o non verificabile; pubblicazione interrotta');
  }
  const publishedCommit = apiCommit.trim();
  if (!FULL_GIT_SHA_RE.test(publishedCommit)) {
    throw new Error(`commit API pubblicato non verificabile: ${publishedCommit}`);
  }
  if (override && publishedCommit !== override && publishedCommit !== publisherCommit) {
    let overrideIsAncestor = false;
    try {
      overrideIsAncestor = await isAncestorImpl(override, publishedCommit);
    } catch (error) {
      throw new Error(
        `commit API osservato ${publishedCommit} non verificabile rispetto al commit propagato ${override}: ${error?.message ?? String(error)}`,
        { cause: error },
      );
    }
    if (overrideIsAncestor !== true) {
      throw new Error(`commit API osservato ${publishedCommit} diverso da quello propagato ${override}`);
    }
  }
  if (publishedCommit === publisherCommit) return publisherCommit;
  let isAncestor = false;
  try {
    isAncestor = await isAncestorImpl(publishedCommit, publisherCommit);
  } catch (error) {
    throw new Error(
      `commit API ${publishedCommit} non verificabile rispetto al publisher ${publisherCommit}: ${error?.message ?? String(error)}`,
      { cause: error },
    );
  }
  if (isAncestor !== true) {
    let publisherIsAncestor = false;
    try {
      publisherIsAncestor = await isAncestorImpl(publisherCommit, publishedCommit);
    } catch (error) {
      throw new Error(
        `publisher ${publisherCommit} non verificabile rispetto al commit API ${publishedCommit}: ${error?.message ?? String(error)}`,
        { cause: error },
      );
    }
    if (publisherIsAncestor === true) {
      throw new FastPublishApiAdvancedError(publisherCommit, publishedCommit);
    }
    throw new Error(`commit API ${publishedCommit} non e' antenato del publisher ${publisherCommit}; pubblicazione interrotta`);
  }
  if (!override) {
    let latestInputCommit = null;
    try {
      latestInputCommit = await latestApiInputCommitImpl(publisherCommit);
    } catch (error) {
      throw new Error(
        `storia degli input API non verificabile per il commit API ${apiCommit.trim()}: ${error?.message ?? String(error)}`,
        { cause: error },
      );
    }
    if (latestInputCommit) {
      let releaseCoversLatestInput = false;
      try {
        releaseCoversLatestInput = await isAncestorImpl(latestInputCommit, publishedCommit);
      } catch (error) {
        throw new Error(
          `ultimo input API ${latestInputCommit} non verificabile rispetto alla release ${publishedCommit}: ${error?.message ?? String(error)}`,
          { cause: error },
        );
      }
      if (releaseCoversLatestInput !== true) {
        const base = String(pushBefore ?? '').trim();
        if (base) {
          const head = String(pushAfter ?? publisherCommit).trim() || publisherCommit;
          let currentPushHasApiInput = false;
          try {
            currentPushHasApiInput = await currentPushApiInputImpl({ before: base, after: head });
          } catch (error) {
            throw new Error(
              `intervallo della push non verificabile per gli input API ${base}..${head}: ${error?.message ?? String(error)}`,
              { cause: error },
            );
          }
          if (currentPushHasApiInput === true) return head;
        }
        return latestInputCommit;
      }
    }
  }
  return publishedCommit;
}
