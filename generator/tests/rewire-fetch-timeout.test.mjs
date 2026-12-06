import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cancelRewireResponseBody,
  getRewireUrl,
  resolveRewireFetchTimeout,
} from '../scripts/lib/rewire-fetch.mjs';

test('resolveRewireFetchTimeout normalizza valori invalidi senza propagare errori di coercizione', () => {
  assert.equal(resolveRewireFetchTimeout(0), 30_000);
  assert.equal(resolveRewireFetchTimeout('120001'), 120_000);
  assert.equal(resolveRewireFetchTimeout({ valueOf() { throw new Error('bad config'); } }), 30_000);
  assert.equal(resolveRewireFetchTimeout(Symbol('bad config')), 30_000);
});

test('getRewireUrl legge il timeout env al momento della richiesta', async () => {
  const previous = process.env.REWIRE_FETCH_TIMEOUT_MS;
  process.env.REWIRE_FETCH_TIMEOUT_MS = '5';
  try {
    await assert.rejects(
      getRewireUrl('https://example.invalid/runtime-env.json', {
        retries: 1,
        fetchImpl: () => new Promise(() => {}),
      }),
      (error) => error.code === 'REWIRE_FETCH_TIMEOUT' && /after 5ms/.test(error.message),
    );
  } finally {
    if (previous === undefined) delete process.env.REWIRE_FETCH_TIMEOUT_MS;
    else process.env.REWIRE_FETCH_TIMEOUT_MS = previous;
  }
});

test('getRewireUrl abortisce una richiesta che non riceve headers entro la deadline', async () => {
  let signal;
  const pendingFetch = (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  };

  await assert.rejects(
    getRewireUrl('https://example.invalid/data.json', { retries: 1, fetchImpl: pendingFetch, timeoutMs: 10 }),
    (error) => {
      assert.equal(error.name, 'TimeoutError');
      assert.equal(error.code, 'REWIRE_FETCH_TIMEOUT');
      assert.match(error.message, /example\.invalid\/data\.json timed out after 10ms/);
      return true;
    },
  );
  assert.equal(signal.aborted, true);
});

test('getRewireUrl applica la stessa deadline alla lettura del body', async () => {
  let signal;
  const stalledBodyFetch = (_url, options) => {
    signal = options.signal;
    return Promise.resolve({ ok: true, text: () => new Promise(() => {}) });
  };

  await assert.rejects(
    getRewireUrl('https://example.invalid/body.json', { retries: 1, fetchImpl: stalledBodyFetch, timeoutMs: 10 }),
    (error) => error.code === 'REWIRE_FETCH_TIMEOUT',
  );
  assert.equal(signal.aborted, true);
});

test('getRewireUrl cancella il reader del body quando la deadline vince', async () => {
  let cancelled = 0;
  let released = 0;
  let wakeReader;
  const reader = {
    read: () => new Promise((resolve) => { wakeReader = resolve; }),
    cancel: () => {
      cancelled += 1;
      wakeReader?.({ done: true });
    },
    releaseLock: () => { released += 1; },
  };
  const body = {
    locked: false,
    getReader: () => {
      body.locked = true;
      return reader;
    },
  };

  await assert.rejects(
    getRewireUrl('https://example.invalid/reader.json', {
      retries: 1,
      fetchImpl: async () => ({ ok: true, body }),
      timeoutMs: 10,
    }),
    (error) => error.code === 'REWIRE_FETCH_TIMEOUT',
  );
  assert.equal(cancelled, 1);
  assert.ok(released >= 1);
});

test('getRewireUrl cancella il body di una response arrivata dopo l abort', async () => {
  let resolveFetch;
  let cancelled = 0;
  const response = {
    ok: true,
    body: {
      cancel: () => { cancelled += 1; },
    },
  };
  const pending = getRewireUrl('https://example.invalid/late.json', {
    retries: 1,
    fetchImpl: (_url, { signal }) => new Promise((resolve) => {
      resolveFetch = resolve;
      assert.equal(signal.aborted, false);
    }),
    timeoutMs: 10,
  });

  await assert.rejects(pending, (error) => error.code === 'REWIRE_FETCH_TIMEOUT');
  resolveFetch(response);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, 1);
});

test('getRewireUrl aspetta la cancellazione prima di avviare il retry', async () => {
  let calls = 0;
  let cancelled = false;
  let wakeReader;
  const firstReader = {
    read: () => new Promise((resolve) => { wakeReader = resolve; }),
    cancel: () => {
      cancelled = true;
      wakeReader?.({ done: true });
    },
    releaseLock: () => {},
  };
  const firstBody = {
    locked: false,
    getReader: () => {
      firstBody.locked = true;
      return firstReader;
    },
  };

  const result = await getRewireUrl('https://example.invalid/retry-after-cancel.json', {
    retries: 2,
    timeoutMs: 10,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { ok: true, body: firstBody };
      assert.equal(cancelled, true);
      return { ok: true, text: async () => '{"ok":true}' };
    },
  });

  assert.equal(result, '{"ok":true}');
  assert.equal(calls, 2);
});

test('cancelRewireResponseBody è ripetibile su body e reader', async () => {
  let cancels = 0;
  const response = { body: { cancel: () => { cancels += 1; } } };
  await cancelRewireResponseBody(response);
  await cancelRewireResponseBody(response);
  assert.equal(cancels, 2);
});

test('getRewireUrl conserva il retry su un errore HTTP ritentabile', async () => {
  let calls = 0;
  const result = await getRewireUrl('https://example.invalid/retry.json', {
    retries: 2,
    timeoutMs: 100,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? { ok: false, status: 503 }
        : { ok: true, text: async () => '{"ok":true}' };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result, '{"ok":true}');
});

test('getRewireUrl: il signal del chiamante annulla la richiesta in volo e ferma i tentativi successivi', async () => {
  let calls = 0;
  let innerSignal;
  const pendingFetch = (_url, options) => {
    calls += 1;
    innerSignal = options.signal;
    return new Promise(() => {});
  };
  const caller = new AbortController();
  const pending = getRewireUrl('https://example.invalid/data.json', { retries: 4, fetchImpl: pendingFetch, timeoutMs: 30_000, signal: caller.signal });
  setTimeout(() => caller.abort(), 10);
  await assert.rejects(pending, (error) => error.code === 'REWIRE_FETCH_ABORTED' && error.name === 'AbortError');
  assert.equal(innerSignal.aborted, true, 'la richiesta in volo e\' annullata');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, 1, 'nessun nuovo tentativo dopo l\'abort');
});

test('getRewireUrl: un signal gia\' annullato non avvia nessuna richiesta', async () => {
  let calls = 0;
  const caller = new AbortController();
  caller.abort();
  await assert.rejects(
    getRewireUrl('https://example.invalid/data.json', { retries: 2, fetchImpl: () => { calls += 1; return new Promise(() => {}); }, signal: caller.signal }),
    (error) => error.code === 'REWIRE_FETCH_ABORTED',
  );
  assert.equal(calls, 0);
});

test('getRewireUrl: senza signal il comportamento e\' invariato (risposta 200)', async () => {
  const body = await getRewireUrl('https://example.invalid/ok.json', { retries: 1, fetchImpl: async () => new Response('{"ok":true}') });
  assert.equal(body, '{"ok":true}');
});

test('getRewireUrl: un abort durante il backoff chiude subito la chiamata, senza attendere la pausa ne\' ritentare', async () => {
  let calls = 0;
  const failing = () => { calls += 1; return Promise.resolve(new Response('no', { status: 503 })); };
  const caller = new AbortController();
  const started = Date.now();
  const pending = getRewireUrl('https://example.invalid/data.json', { retries: 3, fetchImpl: failing, timeoutMs: 1000, signal: caller.signal });
  setTimeout(() => caller.abort(), 100); // il primo tentativo ha gia' risposto 503: siamo nella pausa di 1 s
  await assert.rejects(pending, (error) => error.code === 'REWIRE_FETCH_ABORTED');
  assert.ok(Date.now() - started < 600, 'la pausa di backoff non trattiene la chiamata');
  assert.equal(calls, 1);
});

test('getRewireUrl: un abort del chiamante durante la lettura dello stream cancella il reader e ne rilascia il lock, senza dipendere dalla risposta', async () => {
  let cancelled = 0;
  let pullCalls = 0;
  const stream = new ReadableStream({
    pull() { pullCalls += 1; return new Promise(() => {}); }, // un upstream che non chiude mai
    cancel() { cancelled += 1; },
  });
  const response = new Response(stream, { status: 200 });
  const caller = new AbortController();
  const pending = getRewireUrl('https://example.invalid/stream.json', { retries: 2, fetchImpl: async () => response, timeoutMs: 30_000, signal: caller.signal });
  await new Promise((resolve) => setTimeout(resolve, 30)); // le intestazioni sono arrivate e il reader sta leggendo
  assert.ok(pullCalls >= 1);
  caller.abort();
  await assert.rejects(pending, (error) => error.code === 'REWIRE_FETCH_ABORTED');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(cancelled, 1, 'reader.cancel() chiamato una volta');
  assert.equal(response.body.locked, false, 'il lock del reader e\' rilasciato');
});
