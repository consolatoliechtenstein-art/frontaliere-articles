/**
 * gh-token-routing.mjs — sceglie, per OGNI chiamata `gh`, quale token provare,
 * cosi' un consumatore del ciclo puo' leggere (o leggere e scrivere) col token
 * d'installazione della GitHub App `frontaliere-automation` e tenere il PAT
 * dell'owner come riserva.
 *
 * ## Perche' esiste
 *
 * Il PAT dell'owner del corpus ha UN bucket REST (5.000/ora) condiviso da
 * tutto il ciclo, e la domanda misurata (~6.500/ora) lo esaurisce ogni ora. Il
 * token d'installazione dell'App ha un bucket proprio. I consumatori che
 * leggono molto (drainer dei follow-up, rescuer delle review) passano da un
 * unico punto `gh(...)`: questo modulo e' la scelta del token in quel punto.
 *
 * ## Contratto (variabili d'ambiente, tutte opzionali)
 *
 *   GH_TOKEN           token di default, come sempre.
 *   GH_READ_TOKEN      se presente, le chiamate di SOLA LETTURA provano prima questo.
 *   GH_FALLBACK_TOKEN  riserva: provata per ultima, solo se il token precedente
 *                      e' stato RIFIUTATO (vedi `isTokenRejection`).
 *
 * Senza `GH_READ_TOKEN` e senza `GH_FALLBACK_TOKEN` la catena ha un solo token
 * e l'ambiente passa al `gh` invariato: nessun cambio di comportamento.
 *
 * ## Il ripiego scatta SOLO su un rifiuto del token, non su un rate limit
 *
 * Un permesso mancante sull'installazione (`Resource not accessible by
 * integration`) o una credenziale non valida (401) non hanno effetto sul
 * server: riprovare con un'altra identita' e' sicuro anche per una scrittura.
 * Un rate limit invece NON fa ripiegare: se il bucket dell'App si esaurisce,
 * spostare il carico sul PAT riporterebbe la saturazione proprio dove si sta
 * evitando; la chiamata fallisce come prima e il consumatore la gestisce.
 *
 * ## Classificazione lettura/scrittura: per ALLOW-LIST
 *
 * Nel dubbio una chiamata e' una scrittura e resta sul token di default
 * (fail-closed sull'identita': la label `agent:fix` che fa partire il fixer
 * deve restare dell'owner, il gate `sender` di issue-fix non ammette l'App).
 * `gh api` e' GET senza `-X` e senza parametri; con `-f/-F/--field/--raw-field/
 * --input` il `gh` reale passa a POST, e `graphql` e' sempre POST.
 */
import { execFileSync } from 'node:child_process';

const READ_SUBCOMMANDS = Object.freeze({
  pr: ['view', 'list', 'diff', 'checks', 'status'],
  issue: ['view', 'list', 'status'],
  run: ['list', 'view'],
  search: ['issues', 'prs', 'repos', 'commits', 'code'],
});

/** Flag di `gh api` che trasformano la richiesta in una scrittura (POST implicito). */
const API_BODY_FLAGS = ['-f', '-F', '--field', '--raw-field', '--input'];
/** Flag di `gh api` il cui valore e' il token successivo (non un endpoint). */
const API_VALUE_FLAGS = new Set(['-H', '--header', '-q', '--jq', '-t', '--template', '--cache', '--hostname']);

/**
 * La chiamata `gh` e' di sola lettura? Pura.
 * @param {string[]} args argomenti di `gh`
 */
export function isReadOnlyGhCall(args) {
  if (!Array.isArray(args) || !args.length) return false;
  const [cmd, sub] = args;
  if (cmd !== 'api') return Array.isArray(READ_SUBCOMMANDS[cmd]) && READ_SUBCOMMANDS[cmd].includes(sub);
  let method = '';
  let hasBody = false;
  let endpoint = '';
  for (let i = 1; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === '-X' || a === '--method') { method = String(args[++i] || '').toUpperCase(); continue; }
    if (a.startsWith('--method=')) { method = a.slice('--method='.length).toUpperCase(); continue; }
    if (a.startsWith('-X') && a.length > 2) { method = a.slice(2).toUpperCase(); continue; }
    if (API_BODY_FLAGS.includes(a)) { hasBody = true; i += 1; continue; }
    if (API_BODY_FLAGS.some((flag) => flag.startsWith('--') && a.startsWith(`${flag}=`))) { hasBody = true; continue; }
    if (API_VALUE_FLAGS.has(a)) { i += 1; continue; }
    if (a.startsWith('-')) continue;
    if (!endpoint) endpoint = a;
  }
  if (endpoint === 'graphql') return false;
  if (method) return method === 'GET';
  return !hasBody;
}

/**
 * I token da provare per questa chiamata, in ordine, senza duplicati e senza
 * valori vuoti. Pura (non muta `env`).
 * @param {string[]} args
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ name: 'read'|'primary'|'fallback', token: string }[]}
 */
export function tokenChainForCall(args, env = process.env) {
  const chain = [];
  const push = (name, token) => {
    const value = String(token || '');
    if (value && !chain.some((entry) => entry.token === value)) chain.push({ name, token: value });
  };
  if (isReadOnlyGhCall(args)) push('read', env.GH_READ_TOKEN);
  push('primary', env.GH_TOKEN);
  push('fallback', env.GH_FALLBACK_TOKEN);
  return chain;
}

/**
 * L'errore dice che il TOKEN e' stato rifiutato (permesso mancante o credenziale
 * non valida), non che il bucket e' esaurito? Pura.
 * @param {{ stderr?: unknown, stdout?: unknown, message?: unknown }|null|undefined} error
 */
export function isTokenRejection(error) {
  const text = [error?.stderr, error?.stdout, error?.message].map((part) => String(part ?? '')).join('\n');
  if (/rate limit/i.test(text)) return false;
  return /Resource not accessible by integration|Bad credentials|HTTP 401\b/i.test(text);
}

/** Le variabili di instradamento non servono al `gh` figlio. */
function childEnv(env, token) {
  const out = { ...env, GH_TOKEN: token };
  delete out.GH_READ_TOKEN;
  delete out.GH_FALLBACK_TOKEN;
  return out;
}

const warned = new Set();

/**
 * Esegue `gh <args>` col primo token della catena che non viene rifiutato.
 * Con un solo token disponibile e' un `execFileSync('gh', ...)` con l'ambiente
 * invariato.
 *
 * @param {string[]} args
 * @param {object} [execOptions] opzioni di `execFileSync` (encoding, maxBuffer, ...)
 * @param {{ env?: Record<string, string|undefined>, exec?: Function, warn?: (line: string) => void }} [deps]
 */
export function execGhRouted(args, execOptions = {}, {
  env = process.env,
  exec = execFileSync,
  warn = (line) => console.error(line),
} = {}) {
  const chain = tokenChainForCall(args, env);
  if (chain.length <= 1) return exec('gh', args, { ...execOptions, env });
  for (let i = 0; i < chain.length; i += 1) {
    try {
      return exec('gh', args, { ...execOptions, env: childEnv(env, chain[i].token) });
    } catch (error) {
      if (i === chain.length - 1 || !isTokenRejection(error)) throw error;
      const key = `${chain[i].name}>${chain[i + 1].name}`;
      if (!warned.has(key)) {
        warned.add(key);
        warn(`::warning::gh ${String(args[0])} ${String(args[1] ?? '')}: token ${chain[i].name} rifiutato (permesso mancante o credenziale non valida); riprovo col token ${chain[i + 1].name}.`);
      }
    }
  }
  return undefined;
}
