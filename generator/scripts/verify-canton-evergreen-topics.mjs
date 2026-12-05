#!/usr/bin/env node
/**
 * verify-canton-evergreen-topics.mjs — verifica (e, con `--write`, timbra) i
 * pool di argomenti non-news per cantone (F4.2, `CANTON_NONNEWS_SECTIONS`).
 *
 *   node generator/scripts/verify-canton-evergreen-topics.mjs --check
 *       Offline. Schema, argomenti minimi (15 sulle sezioni pilota), id/keyword/
 *       URL unici, host ufficiale del cantone, >= 3 citazioni per argomento e
 *       nessun argomento-clone fra cantoni diversi (stesso scheletro, solo il
 *       nome del cantone cambiato).
 *
 *   node generator/scripts/verify-canton-evergreen-topics.mjs --check --online
 *       In piu': ogni fonte ufficiale risponde HTTP 200 e almeno 3 citazioni
 *       compaiono verbatim nel testo della pagina. E' la stessa prova che il
 *       generatore ripete a ogni run prima di usare l'argomento.
 *
 *   ... --section canton-vs   limita a una sezione
 *   ... --write               (con --online) riscrive `verifiedAt` del pool
 *                             solo se TUTTI gli argomenti passano.
 *
 * Su HTTP 429 la fonte si ritenta con attesa crescente (rispettando
 * `Retry-After`) e con una pausa per host; esauriti i tentativi l'argomento e'
 * «non verificabile ora»: non e' ne' verificato ne' fallito, e' riportato a
 * parte e la sua sezione non viene mai timbrata da `--write`.
 *
 * Exit: 0 tutto ok, 1 errori di verifica, 2 uso errato, 3 nessun errore ma
 * almeno un argomento non verificabile ora.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeFileAtomic } from './lib/atomic-write-file.mjs';
import {
  MIN_POOL_TOPICS,
  MIN_VERIFIED_FACTS,
  fetchSourcePage,
  findCrossCantonTemplateClones,
  validateTopicPool,
  verifyTopicOnPage,
} from './lib/canton-nonnews.mjs';

/** Le sezioni pilota del piano F4.2: almeno `MIN_POOL_TOPICS` argomenti. */
export const PILOT_SECTIONS = Object.freeze(['canton-basilea', 'canton-be', 'canton-vs']);

const POOL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'canton-evergreen-topics');
const POLITE_DELAY_MS = 400;

export function loadAllPools(dir = POOL_DIR, only = null) {
  const pools = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const section = file.replace(/\.json$/, '');
    if (only && section !== only) continue;
    pools[section] = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
  }
  return pools;
}

/** Controlli offline: `{ errors: string[] }`. */
export function checkOffline(pools) {
  const errors = [];
  for (const [section, pool] of Object.entries(pools)) {
    const min = PILOT_SECTIONS.includes(section) ? MIN_POOL_TOPICS : 1;
    for (const e of validateTopicPool(pool, { section, minTopics: min })) errors.push(`${section}: ${e}`);
  }
  for (const c of findCrossCantonTemplateClones(pools)) {
    errors.push(`anti-template: ${c.a} ~ ${c.b} (somiglianza ${c.sim.toFixed(2)})`);
  }
  return { errors };
}

export const MAX_RATE_LIMIT_ATTEMPTS = 5;
const RATE_LIMIT_BASE_MS = 5_000;
const RATE_LIMIT_MAX_WAIT_MS = 120_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Avvolge `fetchPage` con: pausa minima per host fra due richieste e, su HTTP
 * 429, nuovi tentativi limitati con attesa crescente (base * 2^n) che non e'
 * mai inferiore a `Retry-After`. Esauriti i tentativi restituisce l'ultima
 * risposta con `rateLimited: true`.
 */
export function withRateLimitRetry(fetchPage, {
  delayMs = POLITE_DELAY_MS, attempts = MAX_RATE_LIMIT_ATTEMPTS, baseMs = RATE_LIMIT_BASE_MS,
  maxWaitMs = RATE_LIMIT_MAX_WAIT_MS, sleepImpl = sleep, now = Date.now, log = () => {},
} = {}) {
  const nextFreeAt = new Map();
  const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
  const pace = async (host) => {
    const wait = (nextFreeAt.get(host) ?? 0) - now();
    if (wait > 0) await sleepImpl(wait);
  };
  return async (url) => {
    const host = hostOf(url);
    let page;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      await pace(host);
      page = await fetchPage(url);
      nextFreeAt.set(host, now() + delayMs);
      if (page?.status !== 429) return page;
      if (attempt === attempts) break;
      const wait = Math.min(maxWaitMs, Math.max(baseMs * 2 ** (attempt - 1), page.retryAfterMs ?? 0));
      log(`… ${host} HTTP 429, tentativo ${attempt}/${attempts}, attendo ${Math.round(wait / 1000)}s`);
      nextFreeAt.set(host, now() + wait);
    }
    return { ...page, rateLimited: true };
  };
}

/**
 * Controlli online sulle fonti, in sequenza. Tre esiti per argomento: ok,
 * fallito (`errors`) e non verificabile ora (`unverifiable`, solo HTTP 429
 * persistente). Una sezione e' in `okSections` solo se tutti gli argomenti sono ok.
 */
export async function checkOnline(pools, {
  fetchPage = fetchSourcePage, delayMs = POLITE_DELAY_MS, log = () => {}, retry = {},
} = {}) {
  const errors = [];
  const unverifiable = [];
  const okSections = new Set();
  const stats = {};
  const paced = withRateLimitRetry(fetchPage, { delayMs, log, ...retry });
  for (const [section, pool] of Object.entries(pools)) {
    let sectionOk = true;
    const st = (stats[section] = { topics: 0, ok: 0, failed: 0, unverifiable: 0 });
    for (const topic of pool.topics || []) {
      st.topics += 1;
      const page = await paced(topic.source.url);
      let problem = '';
      if (page.rateLimited) {
        sectionOk = false;
        st.unverifiable += 1;
        unverifiable.push(`${section}/${topic.id}: non verificabile ora (HTTP 429 persistente)`);
        log(`? ${section}/${topic.id}: non verificabile ora (HTTP 429)`);
        continue;
      }
      if (!page.ok) problem = `fonte non raggiungibile (${page.error || `HTTP ${page.status}`})`;
      else {
        const check = verifyTopicOnPage(topic, page.text);
        if (!check.ok) problem = `solo ${check.found.length}/${MIN_VERIFIED_FACTS} citazioni trovate; mancano: ${check.missing.join(' | ')}`;
      }
      if (problem) {
        sectionOk = false;
        st.failed += 1;
        errors.push(`${section}/${topic.id}: ${problem}`);
        log(`✖ ${section}/${topic.id}: ${problem}`);
      } else {
        st.ok += 1;
        log(`✓ ${section}/${topic.id}`);
      }
    }
    if (sectionOk) okSections.add(section);
  }
  return { errors, unverifiable, okSections, stats };
}

async function main(argv) {
  const args = new Set(argv.filter((a) => a.startsWith('--') && !a.startsWith('--section')));
  const sectionIdx = argv.findIndex((a) => a === '--section');
  const only = sectionIdx >= 0 ? argv[sectionIdx + 1] : (argv.find((a) => a.startsWith('--section='))?.split('=')[1] ?? null);
  if (!args.has('--check') && !args.has('--online')) {
    console.error('uso: verify-canton-evergreen-topics.mjs --check [--online] [--section <id>] [--write]');
    return 2;
  }
  const pools = loadAllPools(POOL_DIR, only);
  if (Object.keys(pools).length === 0) {
    console.error(`nessun pool${only ? ` per ${only}` : ''} in ${POOL_DIR}`);
    return 1;
  }
  const offline = checkOffline(pools);
  for (const e of offline.errors) console.error(`✖ ${e}`);
  let failed = offline.errors.length > 0;
  let unverifiable = [];
  if (args.has('--online')) {
    const online = await checkOnline(pools, { log: (m) => console.error(m) });
    failed = failed || online.errors.length > 0;
    unverifiable = online.unverifiable;
    for (const [section, st] of Object.entries(online.stats)) {
      console.error(`= ${section}: ${st.topics} argomenti, ok ${st.ok}, falliti ${st.failed}, non verificabili ${st.unverifiable}`);
    }
    for (const u of unverifiable) console.error(`? ${u}`);
    if (args.has('--write')) {
      const today = new Date().toISOString().slice(0, 10);
      for (const section of online.okSections) {
        const file = path.join(POOL_DIR, `${section}.json`);
        writeFileAtomic(file, `${JSON.stringify({ ...pools[section], verifiedAt: today }, null, 2)}\n`);
        console.error(`✎ ${section}: verifiedAt=${today}`);
      }
    }
  }
  const count = Object.values(pools).reduce((n, p) => n + (p.topics?.length || 0), 0);
  console.error(failed ? `✖ verifica fallita (${count} argomenti)` : unverifiable.length > 0 ? `… ${count} argomenti, verifica incompleta` : `✓ ${Object.keys(pools).length} pool, ${count} argomenti: ok`);
  if (!failed && unverifiable.length > 0) {
    console.error(`? ${unverifiable.length} argomenti non verificabili ora: ne' verificati ne' timbrati, riprovare`);
    return 3;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
