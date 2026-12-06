import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ackSuccessfulPublisherSections,
  drainCoverPublishers,
  dispatchArguments,
  groupPublisherOutbox,
  isRateLimitError,
  publisherStatusIsComplete,
  publisherStatusDisposition,
  normalizeWorkflowRunPages,
  selectActivePublisherRun,
  selectNewRunId,
  validatePublisherStatus,
  workflowRunListArguments,
  watchPublisherRun,
} from '../../scripts/ci/cover-publisher-drain.mjs';

function outbox(items) {
  return { schema: 1, items };
}

test('il dispatch usa l outbox preesistente per sezione e avvia tutto prima delle attese', async () => {
  const pending = outbox([
    { articleId: 'ag-1', section: 'canton-ag' },
    { articleId: 'ag-2', section: 'canton-ag' },
    { articleId: 'front-1', section: 'frontaliere' },
  ]);
  const groups = groupPublisherOutbox(pending);
  const events = [];
  const status = await drainCoverPublishers({
    outbox: pending,
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    deadlineAt: 10_000,
    now: () => 0,
    dispatch: async ({ section, articleIds, workflow }) => {
      events.push(`dispatch:${section}`);
      assert.deepEqual(articleIds, groups.find((group) => group.section === section).articleIds);
      assert.equal(workflow, section === 'frontaliere' ? 'fast-publish-article.yml' : 'fast-publish-section.yml');
      return { runId: `run-${section}` };
    },
    watch: async ({ section }) => {
      events.push(`watch:${section}`);
      return { status: 'success' };
    },
  });

  assert.deepEqual(events.slice(0, 2), ['dispatch:canton-ag', 'dispatch:frontaliere']);
  assert.deepEqual(events.slice(2).sort(), ['watch:canton-ag', 'watch:frontaliere']);
  assert.deepEqual(status.counts, { started: 2, succeeded: 2, failed: 0, inProgress: 0, notStarted: 0 });
});

test('il publisher cover delle sezioni arma il replay API dello staged backfill', () => {
  assert.deepEqual(dispatchArguments({
    workflow: 'fast-publish-section.yml',
    section: 'canton-ag',
    articleIds: ['iniziativa-parita-salariale-ag'],
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    dispatchNonce: 'cover-canton-ag-test',
  }), [
    'workflow', 'run', 'fast-publish-section.yml',
    '--repo', 'consolatoliechtenstein-art/frontaliere-articles',
    '--ref', 'main',
    '--field', 'section=canton-ag',
    '--field', 'article_ids=["iniziativa-parita-salariale-ag"]',
    '--field', 'bootstrap=false',
    '--field', 'dry_run=false',
    '--field', 'replay_api_after_publish=true',
    '--field', 'dispatch_nonce=cover-canton-ag-test',
  ]);
});

test('alla scadenza lascia i publisher avviati in corso e non ne attende altri', async () => {
  let nowCalls = 0;
  let watchCalls = 0;
  const status = await drainCoverPublishers({
    outbox: outbox([{ articleId: 'svizzera-1', section: 'svizzera' }]),
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    deadlineAt: 1,
    now: () => (nowCalls++ === 0 ? 0 : 2),
    dispatch: async () => ({ runId: 'run-svizzera' }),
    watch: async () => {
      watchCalls += 1;
      return { status: 'success' };
    },
  });

  assert.equal(watchCalls, 0);
  assert.equal(status.sections[0].status, 'in-progress');
  assert.deepEqual(status.counts, { started: 1, succeeded: 0, failed: 0, inProgress: 1, notStarted: 0 });
});

test('un publisher fallito non acka la sua sezione e non trattiene quella riuscita', async () => {
  const pending = outbox([
    { articleId: 'ag-1', section: 'canton-ag' },
    { articleId: 'front-1', section: 'frontaliere' },
  ]);
  const status = await drainCoverPublishers({
    outbox: pending,
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    deadlineAt: 10_000,
    now: () => 0,
    dispatch: async ({ section }) => ({ runId: `run-${section}` }),
    watch: async ({ section }) => section === 'canton-ag'
      ? { status: 'failed', error: 'R2 publish failed' }
      : { status: 'success' },
  });

  assert.deepEqual(status.counts, { started: 2, succeeded: 1, failed: 1, inProgress: 0, notStarted: 0 });
  const acknowledged = ackSuccessfulPublisherSections(pending, status);
  assert.deepEqual(acknowledged.acknowledgedSections, ['frontaliere']);
  assert.deepEqual(acknowledged.outbox.items, [{ articleId: 'ag-1', section: 'canton-ag' }]);
});

test('un ack parziale conserva tutte le voci delle sezioni fallite o ancora in corso', () => {
  const pending = outbox([
    { articleId: 'ag-1', section: 'canton-ag' },
    { articleId: 'ag-2', section: 'canton-ag' },
    { articleId: 'front-1', section: 'frontaliere' },
    { articleId: 'zh-1', section: 'canton-zh' },
  ]);
  const acknowledged = ackSuccessfulPublisherSections(pending, {
    sections: [
      { section: 'canton-ag', status: 'success' },
      { section: 'frontaliere', status: 'failed' },
      { section: 'canton-zh', status: 'in-progress' },
    ],
  });

  assert.deepEqual(acknowledged.acknowledgedSections, ['canton-ag']);
  assert.deepEqual(acknowledged.outbox.items, [
    { articleId: 'front-1', section: 'frontaliere' },
    { articleId: 'zh-1', section: 'canton-zh' },
  ]);
});

test('un esito parziale resta non riuscito per il codice del drain, anche con ack parziale', () => {
  assert.equal(publisherStatusIsComplete({ sections: [{ section: 'canton-ag', status: 'success' }] }), true);
  assert.equal(publisherStatusIsComplete({ sections: [{ section: 'canton-ag', status: 'in-progress' }] }), false);
  assert.equal(publisherStatusIsComplete({ sections: [{ section: 'canton-ag', status: 'failed' }] }), false);
  assert.equal(publisherStatusIsComplete({ sections: [] }), false);
});

test('un fallimento terminale non blocca la generazione, ma uno stato attivo la differisce', () => {
  assert.deepEqual(
    publisherStatusDisposition({ sections: [{ section: 'frontaliere', status: 'failed', runId: 'publisher-1' }] }),
    {
      publisherComplete: false,
      publisherFailed: true,
      publisherDeferred: false,
      generationAllowed: true,
    },
  );
  assert.equal(
    publisherStatusDisposition({
      sections: [
        { section: 'frontaliere', status: 'failed' },
        { section: 'canton-ti', status: 'in-progress' },
      ],
    }).generationAllowed,
    false,
  );
  assert.equal(
    publisherStatusDisposition({ sections: [{ section: 'frontaliere', status: 'not-started' }] }).generationAllowed,
    false,
  );
  assert.equal(
    publisherStatusDisposition({ sections: [{ section: 'frontaliere', status: 'failed' }] }).generationAllowed,
    false,
  );
});

test('il contratto dello status rifiuta sezioni vuote, inattese, duplicate o con stato sconosciuto', () => {
  const pending = outbox([
    { articleId: 'ag-1', section: 'canton-ag' },
    { articleId: 'front-1', section: 'frontaliere' },
  ]);
  const valid = {
    sections: [
      { section: 'canton-ag', status: 'in-progress' },
      { section: 'frontaliere', status: 'not-started' },
    ],
  };

  assert.equal(validatePublisherStatus(pending, valid), valid);
  for (const status of [
    { sections: [] },
    { sections: [{ section: 'canton-ag', status: 'success' }] },
    { sections: [{ section: 'canton-ag', status: 'success' }, { section: 'other', status: 'success' }] },
    { sections: [{ section: 'canton-ag', status: 'success' }, { section: 'canton-ag', status: 'success' }] },
    { sections: [{ section: 'canton-ag', status: 'unknown' }, { section: 'frontaliere', status: 'success' }] },
    { sections: [{ section: 'canton-ag' }, { section: 'frontaliere', status: 'success' }] },
  ]) {
    assert.throws(() => validatePublisherStatus(pending, status));
  }
});

function fakeClock(startMs = 0) {
  const clock = { nowMs: startMs, sleeps: [] };
  clock.now = () => clock.nowMs;
  clock.sleepFor = async (ms) => {
    clock.sleeps.push(ms);
    clock.nowMs += ms;
  };
  return clock;
}

const SILENT = () => {};

test('il watcher ritenta una lettura transitoria con il backoff 30s, 60s', async () => {
  const clock = fakeClock();
  let observations = 0;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => {
      observations += 1;
      if (observations === 1) throw new Error('jobs are not visible yet');
      if (observations === 2) return { status: 'in_progress', conclusion: null };
      return { status: 'completed', conclusion: 'success' };
    },
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.deepEqual(result, { status: 'success' });
  assert.equal(observations, 3);
  assert.deepEqual(clock.sleeps, [30_000, 60_000]);
});

test('un publisher riusato in coda torna subito in corso senza nessuna attesa', async () => {
  const clock = fakeClock();
  let observations = 0;
  const logs = [];
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    reusedExisting: true,
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => {
      observations += 1;
      return { status: 'queued', conclusion: null };
    },
    sleepFor: clock.sleepFor,
    log: (message) => logs.push(message),
  });

  assert.equal(result.status, 'in-progress');
  assert.match(result.error, /queued; deferred to the next drain/);
  assert.equal(observations, 1);
  assert.deepEqual(clock.sleeps, []);
  assert.equal(logs.length, 1);
});

test('un publisher appena avviato ha una sola riverifica prima di essere differito se resta in coda', async () => {
  const clock = fakeClock();
  let observations = 0;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => {
      observations += 1;
      return { status: 'queued', conclusion: null };
    },
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.equal(result.status, 'in-progress');
  assert.equal(observations, 2);
  assert.deepEqual(clock.sleeps, [30_000]);
});

test('un publisher appena avviato che parte entro la riverifica viene atteso fino al termine', async () => {
  const clock = fakeClock();
  const statuses = [
    { status: 'queued', conclusion: null },
    { status: 'in_progress', conclusion: null },
    { status: 'completed', conclusion: 'success' },
  ];
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => statuses.shift(),
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.deepEqual(result, { status: 'success' });
  assert.deepEqual(clock.sleeps, [30_000, 60_000]);
});

test('il backoff cresce 30s, 60s, 120s e resta al tetto di 120s', async () => {
  const clock = fakeClock();
  let observations = 0;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => {
      observations += 1;
      return observations < 6
        ? { status: 'in_progress', conclusion: null }
        : { status: 'completed', conclusion: 'success' };
    },
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.deepEqual(result, { status: 'success' });
  assert.deepEqual(clock.sleeps, [30_000, 60_000, 120_000, 120_000, 120_000]);
});

test('un rate limit 403 o 429 ferma il watch senza ritentare e lo dichiara in corso', async () => {
  const messages = [
    'gh: API rate limit exceeded for user ID 1. If you reach out to GitHub Support (HTTP 403)',
    'gh: You have exceeded a secondary rate limit (HTTP 403)',
    'gh: Too Many Requests (HTTP 429)',
  ];
  for (const stderr of messages) {
    const clock = fakeClock();
    let observations = 0;
    const logs = [];
    const result = await watchPublisherRun({
      repo: 'consolatoliechtenstein-art/frontaliere-articles',
      runId: '123',
      deadlineAt: 900_000,
      now: clock.now,
      readRun: async () => {
        observations += 1;
        if (observations === 1) return { status: 'in_progress', conclusion: null };
        const error = new Error('gh api exited with code 1');
        error.stderr = stderr;
        throw error;
      },
      sleepFor: clock.sleepFor,
      log: (message) => logs.push(message),
    });

    assert.equal(result.status, 'in-progress');
    assert.match(result.error, /rate limited while watching run 123/);
    assert.equal(observations, 2, 'nessun tentativo dopo il rate limit');
    assert.deepEqual(clock.sleeps, [30_000]);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /rate limit while watching publisher run 123/);
  }
});

test('un 403 che non e un rate limit resta un errore di osservazione transitorio', async () => {
  const clock = fakeClock();
  let observations = 0;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 900_000,
    now: clock.now,
    readRun: async () => {
      observations += 1;
      if (observations === 1) {
        const error = new Error('gh api exited with code 1');
        error.stderr = 'gh: Resource not accessible by integration (HTTP 403)';
        throw error;
      }
      return { status: 'completed', conclusion: 'success' };
    },
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.deepEqual(result, { status: 'success' });
  assert.equal(observations, 2);
});

test('alla scadenza il watch restituisce in corso con al massimo 2 chiamate al minuto', async () => {
  const clock = fakeClock(1_000_000);
  const callTimes = [];
  const deadlineAt = clock.nowMs + 15 * 60_000;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt,
    now: clock.now,
    readRun: async () => {
      callTimes.push(clock.nowMs);
      return { status: 'in_progress', conclusion: null };
    },
    sleepFor: clock.sleepFor,
    log: SILENT,
  });

  assert.equal(result.status, 'in-progress');
  assert.equal(result.error, 'deadline reached while watching run 123');
  assert.ok(clock.nowMs < deadlineAt, 'resta il margine di scrittura dello status');
  // Il vecchio watcher faceva 450 letture in 15 minuti per sezione.
  assert.ok(callTimes.length <= 12, `troppe letture: ${callTimes.length}`);
  for (const start of callTimes) {
    const inWindow = callTimes.filter((time) => time >= start && time < start + 60_000).length;
    assert.ok(inWindow <= 2, `${inWindow} chiamate in un minuto`);
  }
});

test('il rate limit viene riconosciuto solo da 429 e da messaggi di rate limit', () => {
  const make = (stderr) => Object.assign(new Error('gh failed'), { stderr });
  assert.equal(isRateLimitError(make('API rate limit exceeded (HTTP 403)')), true);
  assert.equal(isRateLimitError(make('Too Many Requests (HTTP 429)')), true);
  assert.equal(isRateLimitError(make('Resource not accessible (HTTP 403)')), false);
  assert.equal(isRateLimitError(new Error('jobs are not visible yet')), false);
});

test('il drain passa al watcher se il publisher e stato riusato o appena avviato', async () => {
  const seen = {};
  await drainCoverPublishers({
    outbox: outbox([
      { articleId: 'a', section: 'reused' },
      { articleId: 'b', section: 'fresh' },
    ]),
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    deadlineAt: 10_000,
    now: () => 0,
    dispatch: async ({ section }) => (section === 'reused'
      ? { runId: '1', dispatchAccepted: false, reusedExisting: true }
      : { runId: '2', dispatchAccepted: true }),
    watch: async ({ section, reusedExisting }) => {
      seen[section] = reusedExisting;
      return { status: 'in-progress', error: 'queued' };
    },
  });

  assert.deepEqual(seen, { reused: true, fresh: false });
});

test('un publisher in coda lascia la sezione in corso: nessun ridispatch e generazione differita', async () => {
  let dispatches = 0;
  const result = await drainCoverPublishers({
    outbox: outbox([{ articleId: 'a', section: 'canton-ag' }]),
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    deadlineAt: 900_000,
    now: () => 0,
    dispatch: async () => {
      dispatches += 1;
      return { runId: '9', dispatchAccepted: false, reusedExisting: true };
    },
    watch: (options) => watchPublisherRun({
      ...options,
      readRun: async () => ({ status: 'queued', conclusion: null }),
      log: SILENT,
    }),
  });

  assert.equal(dispatches, 1);
  assert.equal(result.sections[0].status, 'in-progress');
  assert.deepEqual(result.counts, { started: 0, succeeded: 0, failed: 0, inProgress: 1, notStarted: 0 });
  const disposition = publisherStatusDisposition(result);
  assert.equal(disposition.publisherFailed, false);
  assert.equal(disposition.publisherDeferred, true);
  assert.equal(disposition.generationAllowed, false);
  // L'outbox resta: il prossimo drain riusa il publisher accodato.
  const acked = ackSuccessfulPublisherSections(outbox([{ articleId: 'a', section: 'canton-ag' }]), result);
  assert.equal(acked.outbox.items.length, 1);
});

test('il watcher lascia una finestra di scrittura prima della deadline', async () => {
  let observations = 0;
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 4_000,
    now: () => 0,
    readRun: async () => {
      observations += 1;
      return { status: 'completed', conclusion: 'success' };
    },
    sleepFor: async () => assert.fail('non deve avviare una lettura senza margine'),
  });

  assert.equal(observations, 0);
  assert.deepEqual(result, {
    status: 'in-progress',
    error: 'deadline reached while watching run 123',
  });
});

test('il watcher segnala solo una conclusione terminale negativa come fallimento', async () => {
  const result = await watchPublisherRun({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    runId: '123',
    deadlineAt: 10_000,
    now: () => 0,
    readRun: async () => ({ status: 'completed', conclusion: 'failure' }),
    sleepFor: async () => assert.fail('non deve attendere una run già conclusa'),
  });

  assert.deepEqual(result, {
    status: 'failed',
    error: 'publisher run 123 concluded failure',
  });
});

test('correla la run nuova con il nonce, ignorando una dispatch concorrente della stessa workflow', () => {
  const selected = selectNewRunId([
    { databaseId: 41, createdAt: '2026-10-08T05:00:02Z', displayTitle: 'cover-publish-section / canton-zh / nonce=other' },
    { databaseId: 42, createdAt: '2026-10-08T05:00:01Z', displayTitle: 'cover-publish-section / canton-ag / nonce=target' },
  ], {
    beforeIds: new Set(['40']),
    dispatchNonce: 'target',
  });

  assert.equal(selected?.databaseId, 42);
});

test('appiattisce tutte le pagine delle run e riusa anche una cover attiva piu vecchia', () => {
  const pages = [
    { workflow_runs: Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      created_at: '2026-10-23T10:00:00Z',
      display_title: 'cover-publish-article / frontaliere / nonce=completed',
      status: 'completed',
    })) },
    { workflow_runs: [{
      id: 101,
      created_at: '2026-10-22T05:00:00Z',
      display_title: 'cover-publish-article / frontaliere / nonce=cover-frontaliere-old',
      status: 'in_progress',
    }] },
  ];

  const selected = selectActivePublisherRun(
    normalizeWorkflowRunPages(pages),
    { workflow: 'fast-publish-article.yml', section: 'frontaliere' },
  );
  assert.equal(selected?.databaseId, 101);
});

test('la ricerca delle run usa GET anche quando filtra con -f', () => {
  const args = workflowRunListArguments({
    repo: 'consolatoliechtenstein-art/frontaliere-articles',
    workflow: 'fast-publish-section.yml',
  });

  assert.deepEqual(args, [
    'api', '--paginate', '--slurp',
    '--method', 'GET',
    'repos/consolatoliechtenstein-art/frontaliere-articles/actions/workflows/fast-publish-section.yml/runs',
    '-f', 'event=workflow_dispatch',
    '-f', 'branch=main',
    '-f', 'per_page=100',
  ]);
});

test('riusa la run cover attiva e non seleziona publisher manuali o conclusi', () => {
  const selected = selectActivePublisherRun([
    {
      databaseId: 40,
      createdAt: '2026-10-08T05:00:01Z',
      displayTitle: 'cover-publish-article / frontaliere / nonce=cover-frontaliere-old',
      status: 'queued',
    },
    {
      databaseId: 41,
      createdAt: '2026-10-08T05:00:03Z',
      displayTitle: 'cover-publish-article / frontaliere / nonce=manual-replay',
      status: 'in_progress',
    },
    {
      databaseId: 42,
      createdAt: '2026-10-08T05:00:02Z',
      displayTitle: 'cover-publish-article / frontaliere / nonce=cover-frontaliere-current',
      status: 'in_progress',
    },
    {
      databaseId: 43,
      createdAt: '2026-10-08T05:00:04Z',
      displayTitle: 'cover-publish-article / frontaliere / nonce=cover-frontaliere-done',
      status: 'completed',
    },
  ], { workflow: 'fast-publish-article.yml', section: 'frontaliere' });

  assert.equal(selected?.databaseId, 42);
  assert.equal(
    selectActivePublisherRun([
      {
        databaseId: 44,
        createdAt: '2026-10-08T05:00:05Z',
        displayTitle: 'cover-publish-section / canton-ag / nonce=cover-canton-ag-current',
        status: 'in_progress',
      },
    ], { workflow: 'fast-publish-article.yml', section: 'frontaliere' }),
    null,
  );
});
