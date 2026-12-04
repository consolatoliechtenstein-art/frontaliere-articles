import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FastPublishApiAdvancedError,
  resolvePublishedReleaseCommit,
} from '../../scripts/lib/fast-publish-api-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RENDER_SCRIPT = path.join(ROOT, 'scripts/ci/fast-publish-section-render.sh');
const SHA = (digit) => digit.repeat(40);

test('publisher: un API commit discendente oltre il renderer richiede una continuazione verificata', async () => {
  const publisherCommit = SHA('a');
  const apiCommit = SHA('b');
  const ancestors = new Set([`${publisherCommit}:${apiCommit}`]);
  const error = await resolvePublishedReleaseCommit(publisherCommit, {
    apiReleaseCommitImpl: async () => apiCommit,
    apiReleaseCommitOverride: publisherCommit,
    isAncestorImpl: async (ancestor, descendant) => ancestors.has(`${ancestor}:${descendant}`),
  }).then(
    () => null,
    (value) => value,
  );

  assert.ok(error instanceof FastPublishApiAdvancedError);
  assert.equal(error.code, 'FAST_PUBLISH_API_ADVANCED');
  assert.equal(error.message, `FAST_PUBLISH_API_ADVANCED publisher=${publisherCommit} api=${apiCommit}`);
});

test('publisher: revisioni divergenti o non verificabili restano bloccate', async () => {
  const publisherCommit = SHA('a');
  const apiCommit = SHA('b');
  const unrelatedOverride = SHA('c');
  await assert.rejects(
    resolvePublishedReleaseCommit(publisherCommit, {
      apiReleaseCommitImpl: async () => apiCommit,
      apiReleaseCommitOverride: unrelatedOverride,
      isAncestorImpl: async () => false,
    }),
    (error) => !(error instanceof FastPublishApiAdvancedError)
      && /diverso da quello propagato/u.test(error.message),
  );

  await assert.rejects(
    resolvePublishedReleaseCommit(publisherCommit, {
      apiReleaseCommitImpl: async () => apiCommit,
      isAncestorImpl: async () => { throw new Error('commit non trovato'); },
    }),
    (error) => !(error instanceof FastPublishApiAdvancedError)
      && /non verificabile rispetto al publisher/u.test(error.message),
  );

  await assert.rejects(
    resolvePublishedReleaseCommit(publisherCommit, {
      apiReleaseCommitImpl: async () => apiCommit,
      isAncestorImpl: async () => false,
    }),
    (error) => !(error instanceof FastPublishApiAdvancedError)
      && /non e' antenato/u.test(error.message),
  );
});

test('publisher: una release API avanzata dispatcha una continuation full-section con receipt osservabile', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-publish-api-advance-'));
  const publisherCommit = SHA('a');
  const apiCommit = SHA('b');
  const currentMain = SHA('c');
  const run = (relativePath, body, mode = 0o755) => {
    const target = path.join(temp, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body, { mode });
    fs.chmodSync(target, mode);
    return target;
  };

  try {
    run('scripts/ci/fast-publish-section-render.sh', fs.readFileSync(RENDER_SCRIPT, 'utf8'));
    run('scripts/ci/retry-cmd.sh', '#!/bin/sh\nexec "$@"\n');
    run('scripts/ci/read-main-head.sh', '#!/bin/sh\nprintf "%s\\n" "$TEST_CURRENT_MAIN"\n');
    const freshnessHelper = run('section-source-unaffected.sh', '#!/bin/sh\nexit 0\n');
    run('.replay-dispatcher-source/scripts/ci/section-source-unaffected.sh', '#!/bin/sh\nprintf "%s\\n" dispatch-nonce-77\n');
    const dispatchArgsFile = path.join(temp, 'dispatch-args.txt');
    run(
      '.replay-dispatcher-source/scripts/ci/dispatch-fast-publish-replay.sh',
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$DISPATCH_ARGS_FILE"\n',
    );
    const binDir = path.join(temp, 'bin');
    const gitStub = `#!/bin/sh
case "$1 $2" in
  'rev-parse HEAD') printf '%s\\n' "$TEST_PUBLISHER" ;;
  'cat-file -e') exit 0 ;;
  'merge-base --is-ancestor')
    case "$3:$4" in
      "$TEST_PUBLISHER:$TEST_API"|"$TEST_API:$TEST_CURRENT_MAIN"|"$TEST_PUBLISHER:$TEST_CURRENT_MAIN") exit 0 ;;
    esac
    exit 1
    ;;
esac
exit 2
`;
    run('bin/git', gitStub);
    run('bin/npx', '#!/bin/sh\nprintf "::error::FAST_PUBLISH_API_ADVANCED publisher=%s api=%s\\n" "$TEST_PUBLISHER" "$TEST_API"\nexit 1\n');
    run('bin/node', '#!/bin/sh\nprintf "%s" "$STALE_API_RELEASE"\n');

    const runnerTemp = path.join(temp, 'runner-temp');
    fs.mkdirSync(runnerTemp, { recursive: true });
    const outputFile = path.join(temp, 'github-output.txt');
    fs.writeFileSync(outputFile, '');
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: outputFile,
      GITHUB_RUN_ID: '47435180479',
      SECTION: 'canton-ag',
      ARTICLE_IDS_JSON: '["original-article"]',
      MISSING_PAGE_PATHS_JSON: '[]',
      KNOWN_MISSING_PAGE_PATHS_JSON: '[]',
      BOOTSTRAP: 'false',
      TARGET_BOOTSTRAP: 'false',
      FAST_PUBLISH_ARMED: 'true',
      DRY: 'false',
      EVENT_NAME: 'workflow_dispatch',
      PUSH_BEFORE: '',
      PUSH_AFTER: currentMain,
      PREFLIGHT_HEAD: publisherCommit,
      REMOVE_STALE_CANTON_RSS_FEEDS: 'false',
      CLEANUP_INACTIVE_SURFACE: 'false',
      API_RELEASE_COMMIT: publisherCommit,
      ALLOW_DEFERRED_LIVE_RELEASE: 'false',
      REPLAY_API_AFTER_PUBLISH: 'false',
      COORDINATED_RECOVERY: 'false',
      SOURCE_COMMIT: publisherCommit,
      SOURCE_MAIN_COMMIT: publisherCommit,
      PINNED_REPLAY_MAIN: publisherCommit,
      EXPECTED_MAIN_HEAD: publisherCommit,
      DEFER_STALE_HANDOFF: 'true',
      REF: 'refs/heads/main',
      GH_TOKEN: 'fixture-token',
      REPO: 'example/frontaliere-articles',
      TEST_PUBLISHER: publisherCommit,
      TEST_API: apiCommit,
      TEST_CURRENT_MAIN: currentMain,
      STALE_API_RELEASE: apiCommit,
      SECTION_SOURCE_UNAFFECTED_HELPER: freshnessHelper,
      DISPATCH_ARGS_FILE: dispatchArgsFile,
    };
    const result = spawnSync('bash', [path.join(temp, 'scripts/ci/fast-publish-section-render.sh')], {
      cwd: temp,
      env,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const dispatchArgs = fs.readFileSync(dispatchArgsFile, 'utf8');
    assert.match(dispatchArgs, /-f\narticle_ids=\[\]/u);
    assert.match(dispatchArgs, /-f\nbootstrap=true/u);
    assert.match(dispatchArgs, new RegExp(`-f\\nsource_commit=${currentMain}`));
    assert.match(dispatchArgs, new RegExp(`-f\\nsource_main_commit=${currentMain}`));
    assert.match(dispatchArgs, new RegExp(`-f\\napi_release_commit=${apiCommit}`));
    assert.match(dispatchArgs, /-f\ndispatch_cohort=stale-late-47435180479-canton-ag-n1/u);

    const output = fs.readFileSync(outputFile, 'utf8');
    assert.match(output, /^stale_handoff=true$/mu);
    assert.match(output, new RegExp(`^stale_handoff_head=${currentMain}$`, 'mu'));
    assert.match(output, /^stale_handoff_nonce=dispatch-nonce-77$/mu);
    assert.match(output, /^stale_handoff_title=cover-publish-section \/ canton-ag \/ nonce=dispatch-nonce-77$/mu);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
