import assert from 'node:assert/strict';
import test from 'node:test';

import { gscOAuthToken } from '../scripts/build-section-demand-vocabulary.mjs';

const ENV = { GSC_CLIENT_ID: 'client', GSC_CLIENT_SECRET: 'secret', GSC_REFRESH_TOKEN: 'refresh' };

test('senza il client OAuth di Remote Config non c e token e si passa all ADC', async () => {
  let called = false;
  const token = await gscOAuthToken({}, async () => { called = true; });
  assert.equal(token, null);
  assert.equal(called, false);
  assert.equal(await gscOAuthToken({ ...ENV, GSC_REFRESH_TOKEN: ' ' }, async () => { called = true; }), null);
  assert.equal(called, false);
});

test('con il client OAuth scambia il refresh token senza usare l identita federata', async () => {
  let seen;
  const token = await gscOAuthToken(ENV, async (url, init) => {
    seen = { url, body: init.body.toString(), method: init.method };
    return { ok: true, status: 200, json: async () => ({ access_token: 'access-1' }) };
  });
  assert.equal(token, 'access-1');
  assert.equal(seen.url, 'https://oauth2.googleapis.com/token');
  assert.equal(seen.method, 'POST');
  const body = new URLSearchParams(seen.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'refresh');
});

test('un rifiuto o una risposta senza token falliscono ad alta voce, senza ripiegare sull ADC', async () => {
  await assert.rejects(
    gscOAuthToken(ENV, async () => ({ ok: false, status: 400, json: async () => ({}) })),
    /rifiutato \(400\)/,
  );
  await assert.rejects(
    gscOAuthToken(ENV, async () => ({ ok: true, status: 200, json: async () => ({}) })),
    /assente/,
  );
});
