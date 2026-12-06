/**
 * ── TEMPO SPRECATO SU MODELLI CHE NON POSSONO RISPONDERE (2026-12-05) ───────
 *
 * Tre run `generate production` del corpus (47523670789, 47537992006,
 * 47523513048) hanno pagato, a ogni processo, lo stesso elenco di chiamate
 * perse. Questo file misura i tre correttivi, non la loro presenza:
 *
 *   1. 26 id (6 Groq, 20 OpenRouter `:free`) che hanno risposto HTTP 404 in
 *      OGNI run in cui sono stati provati, con zero successi, non stanno piu' in
 *      DEFAULT_CHAIN. Codex Luna Max resta in testa e gli id vivi restano.
 *   2. Un 429 Groq «on tokens per day (TPD)» marca il modello esaurito AL PRIMO
 *      colpo: niente `Error retry`, niente seconda chiamata identica.
 *   3. Un 429 Cohere Trial «limited to N API calls / month» e' un tetto
 *      dell'ACCOUNT: il primo colpo esaurisce tutti gli id Cohere della catena e
 *      i fratelli non vengono nemmeno chiamati.
 */

import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  AI_MODELS,
  DEFAULT_CHAIN,
  callLLM,
  getStats,
  isProviderQuotaCapError,
  resetState,
} from '../scripts/lib/ai-models.mjs';

// GOOGLE_APPLICATION_CREDENTIALS va tolta: con una chiave valida nella shell il
// ScoreStore carica E scrive il ledger di produzione (`ai_model_scores/_all`),
// e un test che marca sette id Cohere come esauriti supera la soglia di
// flush immediato.
const ENV_KEYS = [
  'AI_MODELS_FORCE_CHAIN', 'AI_MODELS_PREFER', 'GROQ_API_KEY', 'COHERE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
];

// Gli id tolti dalla catena, per nome di costante: la lista e' quella misurata
// nei tre log. Se uno torna in catena deve tornare con una prova nuova.
const DEAD_404 = [
  'GROQ_LLAMA_3_3', 'GROQ_QWEN3_32B', 'GROQ_LLAMA_4_SCT', 'GROQ_LLAMA_3_1_8B',
  'GROQ_COMPOUND', 'GROQ_COMPOUND_FULL',
  'OR_LLAMA_3_3', 'OR_GEMMA_3_27B', 'OR_TRINITY', 'OR_DOLPHIN_24B', 'OR_QWEN3_CODER',
  'OR_QWEN3_NEXT_80B', 'OR_STEPFUN_FLASH', 'OR_NV_NEMOTRON_30B', 'OR_MINIMAX_M25',
  'OR_GPT_OSS_120B', 'OR_HERMES_405B', 'OR_GLM_45_AIR', 'OR_GEMMA_3_12B',
  'OR_NV_NEMOTRON_9B', 'OR_TRINITY_MINI', 'OR_GPT_OSS_20B', 'OR_NV_NEMOTRON_12B_VL',
  'OR_GEMMA_3N_E4B', 'OR_DEEPSEEK_V4_FLASH', 'OR_LLAMA_3_2_3B',
];

const GROQ_TPD_BODY = JSON.stringify({
  error: {
    message: 'Rate limit reached for model `openai/gpt-oss-120b` in organization `org_test` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 199990, Requested 5000. Please try again in 6m.',
    type: 'tokens',
    code: 'rate_limit_exceeded',
  },
});

const GROQ_TPM_BODY = JSON.stringify({
  error: {
    message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 7900, Requested 5000. Please try again in 3s.',
    type: 'tokens',
    code: 'rate_limit_exceeded',
  },
});

const COHERE_TRIAL_BODY = JSON.stringify({
  error: {
    message: 'You are using a Trial key, which is limited to 1000 API calls / month. You can continue to use the Trial key for free or upgrade to a Production key with higher rate limits at https://dashboard.cohere.com/api-keys.',
  },
});

const COHERE_TRIAL_PER_MINUTE_BODY = JSON.stringify({
  error: { message: 'You are using a Trial key, which is limited to 20 API calls / minute.' },
});

function response(status, body) {
  return {
    ok: false,
    status,
    headers: new Map(),
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

const MESSAGES = [{ role: 'user', content: 'x' }];
const CALL_OPTS = { maxRetriesPerModel: 2, backoffMs: 1, timeout: 5000 };

describe('catena: nessun id che risponde solo 404', () => {
  it('i 26 id misurati morti non sono piu\' in DEFAULT_CHAIN, ma restano nel catalogo', () => {
    for (const key of DEAD_404) {
      assert.ok(AI_MODELS[key], `AI_MODELS.${key} deve restare nel catalogo (il ledger e i test lo nominano)`);
      assert.equal(DEFAULT_CHAIN.includes(AI_MODELS[key]), false, `${key} e' tornato in DEFAULT_CHAIN`);
    }
    assert.equal(DEAD_404.length, 26);
  });

  it('Codex Luna Max resta il primo provider e i fallback vivi restano', () => {
    assert.equal(DEFAULT_CHAIN[0], AI_MODELS.CODEX_CLI_PRIMARY);
    for (const key of [
      'GROQ_GPT_OSS_120B', 'GROQ_GPT_OSS_20B', 'GROQ_GPT_OSS_SAFE',
      'OR_GEMMA_4_31B', 'OR_GEMMA_4_26B', 'ZAI_GLM_45_FLASH', 'COH_CMD_A',
      'OR_NEMOTRON_3_ULTRA_550B', 'OR_ERNIE_5_5_FLASH',
      'OR_NEMOTRON_3_5_SUPER_VL', 'OR_NEMOTRON_3_5_LIGHTNING',
      'OR_PARTICLE_1', 'OR_NEMOTRON_3_NANO_OMNI', 'OR_FLINT_1_1', 'OR_LFM3_1_7B',
    ]) {
      assert.ok(AI_MODELS[key], `AI_MODELS.${key} non esiste`);
      assert.ok(DEFAULT_CHAIN.includes(AI_MODELS[key]), `${key} doveva restare in catena`);
    }
  });
});

describe('429 con tetto giornaliero Groq: al primo colpo, senza retry', () => {
  let envBackup;
  let realFetch;
  let realWarn;
  let realLog;

  beforeEach(() => {
    envBackup = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.GROQ_API_KEY = 'groq-test-key';
    realFetch = globalThis.fetch;
    realWarn = console.warn;
    realLog = console.log;
    console.warn = () => {};
    console.log = () => {};
    resetState();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    console.log = realLog;
    for (const k of ENV_KEYS) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    resetState();
  });

  it('tokens per day: una sola chiamata, modello esaurito per il resto della run', async () => {
    process.env.AI_MODELS_FORCE_CHAIN = AI_MODELS.GROQ_GPT_OSS_120B;
    let calls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/chat/completions')) calls++;
      return response(429, GROQ_TPD_BODY);
    };

    await assert.rejects(() => callLLM(MESSAGES, CALL_OPTS));

    assert.equal(calls, 1, `il tetto giornaliero doveva fermare il modello al primo 429, chiamate: ${calls}`);
    assert.deepEqual(getStats().exhaustedModels, [AI_MODELS.GROQ_GPT_OSS_120B]);
  });

  it('tokens per minute: resta un 429 transitorio, ritentato come prima', async () => {
    process.env.AI_MODELS_FORCE_CHAIN = AI_MODELS.GROQ_GPT_OSS_120B;
    let calls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/chat/completions')) calls++;
      return response(429, GROQ_TPM_BODY);
    };

    await assert.rejects(() => callLLM(MESSAGES, CALL_OPTS));

    assert.equal(calls, 2, `il limite al minuto deve mantenere i due tentativi, chiamate: ${calls}`);
  });
});

describe('429 Cohere Trial mensile: tetto dell\'account, non del modello', () => {
  let envBackup;
  let realFetch;
  let realWarn;

  beforeEach(() => {
    envBackup = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.COHERE_API_KEY = 'cohere-test-key';
    realFetch = globalThis.fetch;
    realWarn = console.warn;
    console.warn = () => {};
    resetState();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    for (const k of ENV_KEYS) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    resetState();
  });

  it('il predicato riconosce il mensile e non il limite al minuto', () => {
    assert.equal(isProviderQuotaCapError(429, COHERE_TRIAL_BODY), true);
    assert.equal(isProviderQuotaCapError(429, COHERE_TRIAL_PER_MINUTE_BODY), false);
    assert.equal(isProviderQuotaCapError(500, COHERE_TRIAL_BODY), false);
    assert.equal(isProviderQuotaCapError(429, ''), false);
  });

  it('il primo 429 mensile esaurisce tutti gli id Cohere e i fratelli non vengono chiamati', async () => {
    process.env.AI_MODELS_FORCE_CHAIN = [
      AI_MODELS.COH_CMD_A, AI_MODELS.COH_CMD_R_PLUS, AI_MODELS.COH_CMD_A_REASON,
    ].join(',');
    const urls = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/chat/completions')) urls.push(`${url}|${JSON.parse(init.body).model}`);
      return response(429, COHERE_TRIAL_BODY);
    };

    await assert.rejects(() => callLLM(MESSAGES, CALL_OPTS));

    assert.equal(urls.length, 1, `serviva una sola chiamata, viste: ${urls.join(' ; ')}`);
    const exhausted = getStats().exhaustedModels;
    for (const id of [AI_MODELS.COH_CMD_A, AI_MODELS.COH_CMD_R_PLUS, AI_MODELS.COH_CMD_A_REASON, AI_MODELS.COH_CMD_R]) {
      assert.ok(exhausted.includes(id), `${id} doveva essere esaurito, visti: ${exhausted.join(', ')}`);
    }
  });

  it('il limite al minuto della stessa chiave non esaurisce i fratelli', async () => {
    process.env.AI_MODELS_FORCE_CHAIN = AI_MODELS.COH_CMD_A;
    globalThis.fetch = async () => response(429, COHERE_TRIAL_PER_MINUTE_BODY);

    await assert.rejects(() => callLLM(MESSAGES, { ...CALL_OPTS, maxRetriesPerModel: 1 }));

    assert.equal(getStats().exhaustedModels.includes(AI_MODELS.COH_CMD_R), false);
  });
});
