/**
 * gh-read-token.mjs — instrada le chiamate `gh` di SOLA LETTURA su un token
 * separato (`GH_READ_TOKEN`), lasciando le mutazioni sul token principale
 * (`GH_TOKEN`).
 *
 * Serve ai consumatori che leggono molto ma scrivono poco e per cui la scrittura
 * richiede l'identità dell'owner (la label `agent:fix` che fa partire il fixer) o
 * un evento `issues: opened` (che un GITHUB_TOKEN non emette). Le letture vanno
 * sul bucket dell'App o del GITHUB_TOKEN, le scritture restano sul PAT/App.
 *
 * Senza `GH_READ_TOKEN` l'ambiente non cambia: il comportamento precedente e'
 * identico. La classificazione e' per ALLOW-LIST: nel dubbio una chiamata e' una
 * scrittura e resta sul token principale (fail-closed sull'identita').
 */

const READ_SUBCOMMANDS = Object.freeze({
  pr: ['view', 'list', 'diff', 'checks', 'status'],
  issue: ['view', 'list', 'status'],
  run: ['list', 'view'],
  search: ['issues', 'prs', 'repos', 'commits', 'code'],
});

/** Flag di `gh api` che trasformano la richiesta in una scrittura (POST implicito). */
const API_BODY_FLAGS = new Set(['-f', '-F', '--field', '--raw-field', '--input']);

/**
 * La chiamata `gh` e' di sola lettura? Pura.
 * `gh api`: GET esplicito, oppure nessun metodo e nessun parametro (il `gh` reale
 * passa a POST appena ci sono `-f/-F/--field/--raw-field/--input`). `graphql` e'
 * sempre POST: scrittura per costruzione.
 * @param {string[]} args argomenti di `gh`
 */
export function isReadOnlyGhCall(args) {
  if (!Array.isArray(args) || !args.length) return false;
  const [cmd, sub] = args;
  if (cmd === 'api') {
    let method = '';
    let hasBody = false;
    let endpoint = '';
    for (let i = 1; i < args.length; i += 1) {
      const a = String(args[i]);
      if (a === '-X' || a === '--method') { method = String(args[++i] || '').toUpperCase(); continue; }
      if (a.startsWith('--method=')) { method = a.slice('--method='.length).toUpperCase(); continue; }
      if (a.startsWith('-X') && a.length > 2) { method = a.slice(2).toUpperCase(); continue; }
      if (API_BODY_FLAGS.has(a) || [...API_BODY_FLAGS].some((f) => f.startsWith('--') && a.startsWith(`${f}=`))) {
        hasBody = true;
        if (API_BODY_FLAGS.has(a)) i += 1;
        continue;
      }
      if (['-H', '--header', '-q', '--jq', '-t', '--template', '--cache', '--hostname'].includes(a)) { i += 1; continue; }
      if (a.startsWith('-')) continue;
      if (!endpoint) endpoint = a;
    }
    if (endpoint === 'graphql') return false;
    if (method) return method === 'GET';
    return !hasBody;
  }
  return Array.isArray(READ_SUBCOMMANDS[cmd]) && READ_SUBCOMMANDS[cmd].includes(sub);
}

/**
 * Ambiente per una chiamata `gh`: le letture usano `GH_READ_TOKEN` quando e'
 * impostato, tutto il resto l'ambiente invariato. Pura (non muta `env`).
 * @param {string[]} args
 * @param {Record<string, string|undefined>} [env]
 */
export function ghEnvForCall(args, env = process.env) {
  const readToken = env.GH_READ_TOKEN || '';
  if (readToken && isReadOnlyGhCall(args)) return { ...env, GH_TOKEN: readToken };
  return env;
}
