#!/usr/bin/env node
/**
 * select-github-token.mjs — sceglie, per UN workflow, il token con cui scrive
 * (o legge) su GitHub: l'installation token della GitHub App `frontaliere-automation`
 * se copre davvero ciò che serve, altrimenti il PAT operativo del corpus.
 *
 * ## Perché esiste
 *
 * Il PAT dell'owner ha un solo bucket REST (5.000/ora) condiviso da tutto il
 * ciclo. Il token d'installazione dell'App ha un bucket proprio. Spostare i
 * consumatori che NON hanno bisogno dell'identità dell'owner libera il PAT per
 * chi ne ha davvero bisogno (per esempio la label `agent:fix`, che il gate sender
 * di `issue-fix.yml` accetta solo dall'owner, da `valerielinc-ops` e da `claude*`).
 *
 * ## Contratto
 *
 *   node scripts/ci/mint-app-token.mjs                       # step precedente, continue-on-error
 *   node scripts/ci/select-github-token.mjs --out GH_WRITE_TOKEN \
 *        --need issues:write,actions:write
 *
 * Legge `APP_TOKEN` e `APP_TOKEN_PERMISSIONS` (scritti da mint-app-token.mjs in
 * $GITHUB_ENV) e `CORPUS_RUNTIME_PAT`. Scrive in $GITHUB_ENV:
 *   <out>=<token>            vuoto se non c'è nessun token utilizzabile
 *   <out>_SOURCE=app|pat|none
 *
 * Il token arriva allo step successivo come VARIABILE DI SHELL, mai interpolato
 * da `env.*` (vedi scan-runtime-token-handoff.mjs: il contesto `env` può restare
 * vuoto e ricadere in silenzio su GITHUB_TOKEN).
 *
 * ## Fail-soft, non fail-open
 *
 * Non esce mai non-zero per un token mancante: se l'App non si conia (secret
 * assenti, installazione senza il permesso richiesto, API in errore) ripiega sul
 * PAT e lo SCRIVE nel log come `::warning::`, così il ripiego è visibile e il
 * job non cade. Se manca anche il PAT, `<out>` resta vuoto e `<out>_SOURCE=none`:
 * decide lo step che lo usa (i consumatori del ciclo restano fail-closed o
 * ripiegano su GITHUB_TOKEN come prima). Un livello `write` copre `read`.
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LEVEL = Object.freeze({ read: 1, write: 2, admin: 3 });
const NEED_RE = /^([a-z_]+):(read|write)$/;

/**
 * `actions:write,issues:read` -> `{ actions: 'write', issues: 'read' }`.
 * Una voce malformata viene ignorata (fail-closed: non conta come grant).
 * @param {string|undefined} list
 */
export function parsePermissions(list) {
  const out = {};
  for (const part of String(list || '').split(',')) {
    const m = /^([a-z_]+):(read|write|admin)$/.exec(part.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/**
 * Parsing rigoroso dei permessi richiesti: una voce non valida è un errore di
 * chi scrive il workflow e va gridata, non scartata in silenzio.
 * @param {string|undefined} value
 * @returns {string[]}
 */
export function parseNeeds(value) {
  const needs = String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const need of needs) {
    if (!NEED_RE.test(need)) throw new Error(`--need: voce non valida «${need}» (atteso nome:read|write)`);
  }
  return needs;
}

/**
 * Permessi richiesti che l'insieme concesso NON copre.
 * @param {Record<string, string>} granted
 * @param {string[]} needs
 */
export function missingPermissions(granted, needs) {
  return needs.filter((need) => {
    const [name, level] = need.split(':');
    return (LEVEL[granted[name]] || 0) < LEVEL[level];
  });
}

/**
 * Decisione pura: App se presente e sufficiente, altrimenti PAT, altrimenti nulla.
 * @param {{ env?: Record<string, string|undefined>, needs?: string[] }} opts
 * @returns {{ source: 'app'|'pat'|'none', token: string, reason: string }}
 */
export function selectToken({ env = process.env, needs = [] } = {}) {
  const appToken = env.APP_TOKEN || '';
  const pat = env.CORPUS_RUNTIME_PAT || '';
  let reason;
  if (!appToken) {
    reason = 'token App non coniato (secret APP_ID/APP_PRIVATE_KEY assenti o mint fallito)';
  } else {
    const missing = missingPermissions(parsePermissions(env.APP_TOKEN_PERMISSIONS), needs);
    if (!missing.length) return { source: 'app', token: appToken, reason: 'permessi coperti' };
    reason = `l'installazione non concede ${missing.join(', ')}`;
  }
  if (pat) return { source: 'pat', token: pat, reason };
  return { source: 'none', token: '', reason: `${reason}; nessun PAT operativo disponibile` };
}

function parseArgs(argv) {
  const out = { out: 'GH_WRITE_TOKEN', need: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') out.out = argv[++i] || '';
    else if (argv[i] === '--need') out.need = argv[++i] || '';
    else throw new Error(`argomento sconosciuto: ${argv[i]}`);
  }
  if (!/^[A-Z][A-Z0-9_]*$/.test(out.out)) throw new Error(`--out: nome di variabile non valido «${out.out}»`);
  return out;
}

export function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = parseArgs(argv);
  const needs = parseNeeds(args.need);
  const choice = selectToken({ env, needs });
  const need = needs.join(',') || 'nessuno';
  if (choice.source === 'app') {
    log(`[token] ${args.out}: installation token della GitHub App (permessi richiesti: ${need}).`);
  } else if (choice.source === 'pat') {
    log(`::warning::[token] ${args.out}: ripiego sul PAT operativo del corpus — ${choice.reason}. Permessi richiesti: ${need}.`);
  } else {
    log(`::warning::[token] ${args.out}: nessun token utilizzabile — ${choice.reason}. Permessi richiesti: ${need}.`);
  }
  if (choice.token) log(`::add-mask::${choice.token}`);
  const file = env.GITHUB_ENV;
  if (file) {
    appendFileSync(file, `${args.out}=${choice.token}\n${args.out}_SOURCE=${choice.source}\n`);
  }
  return choice;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  try {
    main();
  } catch (error) {
    console.error(`::error::select-github-token: ${error.message}`);
    process.exit(2);
  }
}
