import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planRendererRefresh,
  rendererRefreshCursor,
  RENDERER_REFRESH_BATCH_SIZE,
} from '../../scripts/ci/renderer-refresh-plan.mjs';

function ids(prefix, count) {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(5, '0')}`);
}

function countBatches(sourcePlan) {
  let cursor = '';
  let batches = 0;
  let frontaliereBatches = 0;
  let svizzeraBatches = 0;
  while (true) {
    const plan = planRendererRefresh({ sourcePlan, afterCursor: cursor });
    if (plan.selected.length === 0) return { batches, frontaliereBatches, svizzeraBatches };
    batches += 1;
    if (plan.selected[0].section === 'frontaliere') frontaliereBatches += 1;
    else svizzeraBatches += 1;
    cursor = plan.nextCursor;
  }
}

test('il piano osservato 4541/2921 articoli si divide in 36/23 batch riprendibili', () => {
  const sourcePlan = [
    { section: 'frontaliere', ids: ids('front-', 4541) },
    { section: 'svizzera', ids: ids('swiss-', 2921) },
  ];

  assert.equal(RENDERER_REFRESH_BATCH_SIZE, 128);
  assert.deepEqual(countBatches(sourcePlan), {
    batches: 59,
    frontaliereBatches: 36,
    svizzeraBatches: 23,
  });
});

test('il cursore riprende dopo l’ultimo ID riuscito e apre le aggregazioni una volta per shard', () => {
  const sourcePlan = [
    { section: 'frontaliere', ids: ids('front-', 130) },
    { section: 'svizzera', ids: ids('swiss-', 3) },
  ];

  const first = planRendererRefresh({ sourcePlan });
  assert.equal(first.selected.length, 128);
  assert.equal(first.firstForSection, true);
  assert.equal(first.remainingCount, 5);

  const second = planRendererRefresh({ sourcePlan, afterCursor: first.nextCursor });
  assert.deepEqual(second.selected.map(({ id }) => id), ['front-00128', 'front-00129']);
  assert.equal(second.firstForSection, false);

  const third = planRendererRefresh({ sourcePlan, afterCursor: second.nextCursor });
  assert.deepEqual(third.selected.map(({ section, id }) => `${section}:${id}`), [
    'svizzera:swiss-00000',
    'svizzera:swiss-00001',
    'svizzera:swiss-00002',
  ]);
  assert.equal(third.firstForSection, true);
  assert.equal(third.remainingCount, 0);
});

test('il planner rifiuta cursori assenti, ID duplicati e batch sopra il limite', () => {
  const sourcePlan = [{ section: 'frontaliere', ids: ['a', 'b'] }];
  assert.throws(
    () => planRendererRefresh({ sourcePlan, afterCursor: rendererRefreshCursor({ section: 'frontaliere', id: 'missing' }) }),
    /cursor is not in the selected plan/,
  );
  assert.throws(
    () => planRendererRefresh({ sourcePlan: [{ section: 'frontaliere', ids: ['a', 'a'] }] }),
    /unique and sorted/,
  );
  assert.throws(
    () => planRendererRefresh({ sourcePlan, batchSize: RENDERER_REFRESH_BATCH_SIZE + 1 }),
    /batchSize must be an integer/,
  );
});

test('il cursore fa round-trip con separatori, percentuali e Unicode senza salti', () => {
  const section = 'frontaliere';
  const articleIds = ['aa::bb', 'café/50%', '🦊'];
  const sourcePlan = [{ section, ids: articleIds }];
  let afterCursor = '';
  for (const id of articleIds) {
    const plan = planRendererRefresh({ sourcePlan, afterCursor, batchSize: 1 });
    assert.deepEqual(plan.selected, [{ section, id }]);
    assert.match(plan.nextCursor, /^frontaliere::[a-zA-Z0-9_-]+$/u);
    afterCursor = plan.nextCursor;
  }
  assert.deepEqual(planRendererRefresh({ sourcePlan, afterCursor }).selected, []);
  for (const invalid of ['frontaliere::?', 'frontaliere::YQ==', `${afterCursor}::extra`]) {
    assert.throws(() => planRendererRefresh({ sourcePlan, afterCursor: invalid }), /invalid renderer refresh cursor/);
  }
});
