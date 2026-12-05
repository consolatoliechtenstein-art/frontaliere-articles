/**
 * fast-publish-api-handoff.mjs — consegna del finalize Fast Publish al
 * listener della API (interruttore `FAST_PUBLISH_API_HANDOFF`).
 *
 * Senza interruttore, dopo l'attesa fuori slot (`await_api_release`), il
 * finalize verifica la release API sotto lo slot `fast-publish-<sezione>` per
 * il tetto del suo step e al timeout accoda una recovery. Per le sezioni nella
 * allowlist (variabile di repo, sezioni separate da virgole o spazi) la
 * verifica dura al massimo 3 minuti; se la release non c'e' ancora scrive su R2 un marker
 * `handoff` per sezione, accanto al manifest delle pagine, e chiude verde senza
 * render. Il listener di publish-api, a release servita, legge i marker delle
 * sole sezioni in allowlist e riattiva il finalize con il nonce deterministico
 * `api-handoff-<sezione>-<api_commit>`. Il finalize riattivato salta il render
 * se il manifest pagine in fase `release` e' gia' a quel commit o oltre (e il
 * marker non chiede piu' quel commit), altrimenti rende e poi cancella il
 * marker. `reconcile-section-pages` segnala i marker non consumati.
 *
 * Marker, scrittura e lettura stanno qui; le decisioni del listener stanno in
 * `scripts/ci/fast-publish-api-only-decision.mjs`, la CLI dei passi in
 * `scripts/ci/fast-publish-api-handoff.mjs`.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fetchWithRefTimeout, releaseFetchWithRefTimeout } from '../../generator/scripts/lib/fetch-with-ref-timeout.mjs';

export const API_HANDOFF_SCHEMA = 1;
export const API_HANDOFF_PREFIX = 'edge/sections/_api-handoffs';
export const API_HANDOFF_NONCE_PREFIX = 'api-handoff-';
export const API_HANDOFF_CACHE_CONTROL = 'public,max-age=60';
export const API_HANDOFF_FILE = 'fast-publish-api-handoff.json';
/** Attesa breve sotto lo slot prima della consegna. */
export const DEFAULT_API_HANDOFF_WAIT_MS = 3 * 60 * 1000;
/** Oltre questa eta' un marker non consumato e' segnalato dal reconcile. */
// Finestra delle run vive lette prima di un risveglio o di una segnalazione:
// sopra la catena piu' lunga di fast-publish-section.yml (resolve 10 + stage
// 360 + coordinate 190 + await 45 + finalize 360 = 965 minuti) piu' un pending
// accodato dietro una run di quella durata. Il default di 6 ore dello script
// delle run vive perderebbe un finalize lungo e il dispatch sostituirebbe il
// pending di `queue: single`.
export const API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS = 48;
export const DEFAULT_API_HANDOFF_STALE_MS = 2 * 60 * 60 * 1000;
export const API_HANDOFF_MAX_RUNS = 10;

const SECTION_RE = /^canton-[a-z0-9-]+$/u;
const SHA_RE = /^[a-f0-9]{40}$/u;
const NONCE_RE = /^api-handoff-(canton-[a-z0-9-]+)-([a-f0-9]{40})$/u;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sortedUnique = (values) => [...new Set(values)].sort();
const stringList = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : []);

/** Allowlist della variabile di repo: sezioni cantonali valide, il resto e' ignorato. */
export function parseApiHandoffAllowlist(raw) {
  return new Set(String(raw ?? '').split(/[\s,]+/u).filter((entry) => SECTION_RE.test(entry)));
}

export function apiHandoffEnabledFor(section, raw) {
  return SECTION_RE.test(section ?? '') && parseApiHandoffAllowlist(raw).has(section);
}

export function apiHandoffNonce(section, apiCommit) {
  if (!SECTION_RE.test(section ?? '') || !SHA_RE.test(apiCommit ?? '')) {
    throw new Error('nonce di consegna API: sezione o commit non validi');
  }
  return `${API_HANDOFF_NONCE_PREFIX}${section}-${apiCommit}`;
}

/** `{section, apiCommit}` per un nonce `api-handoff-*`, `null` per ogni altro nonce. */
export function parseApiHandoffNonce(nonce) {
  const match = String(nonce ?? '').match(NONCE_RE);
  return match ? { section: match[1], apiCommit: match[2] } : null;
}

export function isApiHandoffNonce(nonce) {
  return String(nonce ?? '').startsWith(API_HANDOFF_NONCE_PREFIX);
}

export function apiHandoffKey(section) {
  if (!SECTION_RE.test(section ?? '')) throw new Error(`sezione non valida per il marker di consegna: ${section}`);
  return `${API_HANDOFF_PREFIX}/${section}.json`;
}

export function apiHandoffUrl(section, cdnBase) {
  if (typeof cdnBase !== 'string' || !cdnBase) throw new Error('cdnBase mancante per il marker di consegna');
  return `${cdnBase.replace(/\/+$/u, '')}/${apiHandoffKey(section)}`;
}

/**
 * Il target da riprodurre al risveglio, nella forma degli input di
 * fast-publish-section.yml. Il ramo di restage (rebootstrap) finalizza la
 * sezione intera, quindi consegna un bootstrap senza ids.
 */
export function apiHandoffTarget(target, { rebootstrap = false } = {}) {
  const source = isPlainObject(target) ? target : {};
  const bootstrap = rebootstrap || source.bootstrap === true;
  return {
    ids: bootstrap ? [] : sortedUnique(stringList(source.ids)),
    missingPagePaths: sortedUnique(stringList(source.missingPagePaths)),
    knownMissingPagePaths: sortedUnique(stringList(source.knownMissingPagePaths)),
    bootstrap,
    removeStaleCantonRssFeeds: source.removeStaleCantonRssFeeds === true,
  };
}

/** Unione di due target: una consegna non consumata non perde gli articoli della precedente. */
export function mergeApiHandoffTargets(previous, next) {
  const a = apiHandoffTarget(previous);
  const b = apiHandoffTarget(next);
  const bootstrap = a.bootstrap || b.bootstrap;
  return {
    ids: bootstrap ? [] : sortedUnique([...a.ids, ...b.ids]),
    missingPagePaths: sortedUnique([...a.missingPagePaths, ...b.missingPagePaths]),
    knownMissingPagePaths: sortedUnique([...a.knownMissingPagePaths, ...b.knownMissingPagePaths]),
    bootstrap,
    removeStaleCantonRssFeeds: a.removeStaleCantonRssFeeds || b.removeStaleCantonRssFeeds,
  };
}

export function apiHandoffErrors(doc, { section } = {}) {
  const errors = [];
  if (!isPlainObject(doc)) return ['documento non oggetto'];
  if (doc.schema !== API_HANDOFF_SCHEMA) errors.push(`schema ${doc.schema ?? 'assente'} inatteso`);
  if (!SECTION_RE.test(doc.section ?? '')) errors.push('sezione assente o non cantonale');
  if (section !== undefined && doc.section !== section) errors.push(`sezione ${doc.section ?? 'assente'} diversa da ${section}`);
  if (!SHA_RE.test(doc.apiCommit ?? '')) errors.push('apiCommit assente o non SHA');
  if (!Number.isFinite(Date.parse(doc.createdAt ?? ''))) errors.push('createdAt non valido');
  if (!isPlainObject(doc.target)) errors.push('target assente');
  return errors;
}

/**
 * Nuovo marker, unito a quello non consumato della stessa sezione. Il commit
 * resta il piu' recente fra i due; `createdAt` resta il piu' vecchio, cosi'
 * l'eta' segnalata dal reconcile misura l'attesa reale.
 */
export function buildApiHandoffMarker({
  section,
  apiCommit,
  runId,
  target,
  previous = null,
  now = Date.now(),
  isDescendant = () => false,
}) {
  if (!SECTION_RE.test(section ?? '')) throw new Error(`sezione non valida per la consegna: ${section}`);
  if (!SHA_RE.test(apiCommit ?? '')) throw new Error('commit API della consegna non valido');
  const at = new Date(now).toISOString();
  const run = String(runId ?? '');
  const usable = previous && apiHandoffErrors(previous, { section }).length === 0 ? previous : null;
  if (!usable) {
    return {
      schema: API_HANDOFF_SCHEMA,
      section,
      apiCommit,
      createdAt: at,
      updatedAt: at,
      runs: run ? [run] : [],
      target: apiHandoffTarget(target),
    };
  }
  const keepPrevious = usable.apiCommit !== apiCommit
    && isDescendant(usable.apiCommit, apiCommit) === true;
  return {
    schema: API_HANDOFF_SCHEMA,
    section,
    apiCommit: keepPrevious ? usable.apiCommit : apiCommit,
    createdAt: usable.createdAt,
    updatedAt: at,
    runs: sortedUnique([...stringList(usable.runs), ...(run ? [run] : [])]).slice(-API_HANDOFF_MAX_RUNS),
    target: mergeApiHandoffTargets(usable.target, target),
  };
}

/**
 * Il finalize riattivato rende salvo che la sezione sia gia' rilasciata: il
 * manifest pagine in fase `release` copre il commit e nessun marker chiede
 * ancora proprio quel commit. Un marker presente sullo stesso commit vuol dire
 * consegna non consumata (anche se un altro target ha gia' rilasciato), e una
 * lettura non verificabile non autorizza il salto.
 */
export function apiHandoffRenderDecision({ apiCommit, marker, pageManifest, isDescendant = () => false }) {
  if (!SHA_RE.test(apiCommit ?? '')) return { render: true, reason: 'commit API del risveglio non valido' };
  if (marker?.state === 'ok' && marker.doc?.apiCommit === apiCommit) {
    return { render: true, reason: `consegna ${apiCommit} non ancora consumata` };
  }
  if (marker?.state !== 'ok' && marker?.state !== 'absent') {
    return { render: true, reason: `marker non verificabile (${marker?.reason ?? 'stato sconosciuto'})` };
  }
  if (pageManifest?.state !== 'ok') {
    return { render: true, reason: `manifest pagine non verificabile (${pageManifest?.state ?? 'assente'})` };
  }
  const doc = pageManifest.doc ?? {};
  if (doc.phase !== 'release') {
    return { render: true, reason: `manifest pagine in fase ${doc.phase ?? 'non dichiarata'}` };
  }
  const covered = doc.commit === apiCommit || isDescendant(doc.commit, apiCommit) === true;
  if (!covered) return { render: true, reason: `release pagine ${doc.commit} precedente a ${apiCommit}` };
  return { render: false, reason: `release pagine gia' a ${doc.commit}, che copre ${apiCommit}` };
}

/** Marker non consumati oltre la soglia e senza una run viva della sezione. */
export function staleApiHandoffs({ markers, liveSections = [], now = Date.now(), staleMs = DEFAULT_API_HANDOFF_STALE_MS }) {
  const live = new Set(liveSections);
  const stale = [];
  for (const marker of Array.isArray(markers) ? markers : []) {
    if (marker?.state !== 'ok') continue;
    const created = Date.parse(marker.doc?.createdAt ?? '');
    if (!Number.isFinite(created)) continue;
    const ageMs = now - created;
    if (ageMs < staleMs || live.has(marker.section)) continue;
    stale.push({
      section: marker.section,
      apiCommit: marker.doc.apiCommit,
      ageMinutes: Math.floor(ageMs / 60_000),
      runs: stringList(marker.doc.runs),
    });
  }
  return stale.sort((a, b) => a.section.localeCompare(b.section));
}

/** Lettura fail-closed come per il manifest pagine: 404 = nessuna consegna, altro = unknown. */
export async function fetchApiHandoff(section, {
  cdnBase,
  fetchImpl = fetch,
  attempts = 3,
  retryDelayMs = 1_000,
  timeoutMs = 20_000,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const url = apiHandoffUrl(section, cdnBase);
  let last = { state: 'unknown', section, reason: 'marker non verificabile' };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchWithRefTimeout(`${url}?_h=${Date.now()}.${attempt}`, {
        headers: { 'user-agent': 'frontaliere-section-pages/1 (+https://frontaliereticino.ch)' },
      }, timeoutMs, fetchImpl);
      if (response.status === 404) {
        releaseFetchWithRefTimeout(response);
        return { state: 'absent', section };
      }
      if (response.status !== 200) {
        releaseFetchWithRefTimeout(response);
        last = { state: 'unknown', section, reason: `HTTP ${response.status}` };
      } else {
        const doc = await response.json();
        const errors = apiHandoffErrors(doc, { section });
        return errors.length === 0
          ? { state: 'ok', section, doc }
          : { state: 'unknown', section, reason: errors.join('; ') };
      }
    } catch (error) {
      last = { state: 'unknown', section, reason: error?.message ?? String(error) };
    }
    if (attempt < attempts && retryDelayMs > 0) await sleepImpl(retryDelayMs);
  }
  return last;
}

function runHelper(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 300_000 });
  process.stderr.write(result.stderr ?? '');
  return { code: result.status ?? 1, stdout: result.stdout ?? '' };
}

/** PUT del marker; vero solo con la conferma esplicita dell'helper R2. */
export function writeApiHandoff(marker, { runImpl = runHelper, tmpDir = process.env.RUNNER_TEMP || os.tmpdir() } = {}) {
  const errors = apiHandoffErrors(marker);
  if (errors.length > 0) throw new Error(`marker di consegna non valido: ${errors.join('; ')}`);
  const local = path.join(tmpDir, `.api-handoff-${marker.section}.json`);
  try {
    fs.writeFileSync(local, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
    const result = runImpl('bash', ['scripts/lib/upload-cdn-file.sh', local, apiHandoffKey(marker.section), API_HANDOFF_CACHE_CONTROL]);
    return result.code === 0 && result.stdout.includes('✅ uploaded');
  } finally {
    fs.rmSync(local, { force: true });
  }
}

/** DELETE del marker; vero solo con la conferma esplicita dell'helper R2. */
export function clearApiHandoff(section, { runImpl = runHelper } = {}) {
  const result = runImpl('bash', ['scripts/lib/delete-cdn-file.sh', apiHandoffKey(section)]);
  return result.code === 0 && result.stdout.includes('✅ deleted');
}
