import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  getServiceAccountAccessToken,
  isExternalAccountCredential,
  isServiceAccountKey,
  isUsableGoogleCredential,
} from '../scripts/lib/google-service-account-token.mjs';

const SCOPE = 'https://www.googleapis.com/auth/datastore';
const externalAccount = {
  type: 'external_account',
  audience: '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/g',
  subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
  token_url: 'https://sts.googleapis.com/v1/token',
  credential_source: { file: '/nonexistent/token' },
};

function fakeAuthFactory(result, seen = []) {
  return async (options) => {
    seen.push(options);
    return { getClient: async () => ({ getAccessToken: async () => result }) };
  };
}

test('external_account: token via google-auth-library (client finto, niente rete)', async () => {
  const seen = [];
  const token = await getServiceAccountAccessToken(externalAccount, SCOPE, {
    authFactory: fakeAuthFactory({ token: 'adc-token' }, seen),
  });
  assert.equal(token, 'adc-token');
  assert.deepEqual(seen[0].scopes, [SCOPE]);
  assert.equal(seen[0].credentials, externalAccount);
});

test('external_account: accetta anche un token stringa e rifiuta il vuoto', async () => {
  assert.equal(await getServiceAccountAccessToken(externalAccount, SCOPE, { authFactory: fakeAuthFactory('plain') }), 'plain');
  await assert.rejects(
    getServiceAccountAccessToken(externalAccount, SCOPE, { authFactory: fakeAuthFactory({ token: null }) }),
    /no access token/u,
  );
});

test('chiave di service account: resta il percorso JWT, authFactory non viene toccata', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = {
    client_email: 'sa@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  let body;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    body = init.body;
    return new Response(JSON.stringify({ access_token: 'sa-token' }), { status: 200 });
  });
  const token = await getServiceAccountAccessToken(key, SCOPE, {
    authFactory: async () => { throw new Error('non deve essere chiamata'); },
  });
  assert.equal(token, 'sa-token');
  assert.equal(new URLSearchParams(body).get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
});

test('credenziale non riconosciuta: stesso errore di prima', async () => {
  await assert.rejects(getServiceAccountAccessToken({ type: 'authorized_user' }, SCOPE), /missing client_email\/private_key/u);
});

test('predicati di formato', () => {
  assert.ok(isServiceAccountKey({ client_email: 'a', private_key: 'b' }));
  assert.ok(!isServiceAccountKey(externalAccount));
  assert.ok(isExternalAccountCredential(externalAccount));
  assert.ok(isUsableGoogleCredential(externalAccount));
  assert.ok(!isUsableGoogleCredential({}));
  assert.ok(!isUsableGoogleCredential(null));
});
