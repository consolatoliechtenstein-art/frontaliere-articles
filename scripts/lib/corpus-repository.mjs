/**
 * corpus-repository.mjs — l'UNICO punto del corpus dove e' scritta l'identita'
 * del repo (owner/repo). Tutto il resto la legge da qui.
 *
 * Perche' esiste: il corpus ha cambiato account (nanakokyobashi-rgb ->
 * consolatoliechtenstein-art) e ogni script portava la propria costante, con
 * il risultato che meta' del ciclo operava sul repo sbagliato. Se l'account
 * dovesse cambiare ancora, si modifica FALLBACK_REPOSITORY qui (piu' le
 * impostazioni del repo) e nient'altro.
 *
 * Regola: in Actions `GITHUB_REPOSITORY` e' la verita'; la costante di ripiego
 * serve solo fuori da Actions (esecuzione locale, test).
 *
 * File corpus-only: non esiste sul sito.
 */

import { fileURLToPath } from 'node:url';

/** Ripiego unico: l'owner e' scritto QUI e in nessun altro script del corpus. */
export const FALLBACK_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';

/**
 * Account storico del corpus (sospeso il 2026-11-29). Serve SOLO a leggere i
 * riferimenti storici scritti nel testo (`<owner>/frontaliere-articles#N`) e a
 * etichettare prove raccolte su quel repo. NON e' un attore fidato: il repo
 * ripristinato non ha PR ne' commenti di quell'account, e un login che non
 * controlliamo piu' non deve poter firmare claim, lease o PR del ciclo.
 */
export const HISTORICAL_CORPUS_OWNERS = Object.freeze(['nanakokyobashi-rgb']);

const REPOSITORY_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/u;

/** `owner/repo` del corpus: GITHUB_REPOSITORY se ben formato, altrimenti il ripiego. */
export function corpusRepository(env = process.env) {
  const value = String(env?.GITHUB_REPOSITORY ?? '').trim();
  return REPOSITORY_RE.test(value) ? value : FALLBACK_REPOSITORY;
}

export function corpusOwner(env = process.env) {
  return corpusRepository(env).split('/')[0];
}

export function corpusRepoName(env = process.env) {
  return corpusRepository(env).split('/')[1];
}

/** Base pubblica dell'API dati: `https://<owner>.github.io/<repo>` (senza slash finale). */
export function corpusPagesBase(env = process.env) {
  return `https://${corpusOwner(env).toLowerCase()}.github.io/${corpusRepoName(env)}`;
}

/**
 * Nome della variabile d'ambiente (= chiave Remote Config, namespace server)
 * che porta il PAT dell'owner: `GITHUB_PAT_<OWNER>` con i non alfanumerici
 * resi `_` e maiuscole. Per consolatoliechtenstein-art:
 * `GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART`.
 */
export function corpusPatEnvName(env = process.env) {
  return `GITHUB_PAT_${corpusOwner(env).replace(/[^A-Za-z0-9]/gu, '_').toUpperCase()}`;
}

/**
 * Il PAT dell'owner, o stringa vuota se non caricato: la variabile
 * `GITHUB_PAT_<OWNER>` oppure `CORPUS_RUNTIME_PAT`, che i workflow passati a
 * WIF espongono dopo `run-corpus-routing-with-pat.mjs`.
 */
export function corpusPat(env = process.env) {
  return String(env?.[corpusPatEnvName(env)] || env?.CORPUS_RUNTIME_PAT || '');
}

/** Owner corrente, per le allowlist di autori/attori fidati (lo storico no). */
export function corpusTrustedOwners(env = process.env) {
  return [corpusOwner(env)];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Regex di attori fidati del ciclo: i bot/automazioni fissi, `valerielinc-ops`
 * e l'owner corrente del corpus.
 * `owners` sostituisce l'elenco di default (l'owner corrente).
 */
export function trustedActorRegExp({ flags = 'i', env = process.env, owners: ownerList } = {}) {
  // `valerielinc-ops` chiude l'elenco: mai un'alternativa vuota, che accetterebbe il login ''.
  const owners = [...(ownerList ?? corpusTrustedOwners(env)).filter(Boolean), 'valerielinc-ops'].map(escapeRegExp).join('|');
  return new RegExp(
    `^(?:github-actions\\[bot\\]|frontaliere-automation(?:\\[bot\\])?|claude(?:\\[bot\\])?|${owners})$`,
    flags,
  );
}

/**
 * CLI per gli script shell: `node scripts/lib/corpus-repository.mjs <campo>`
 * con campo in repository | owner | name | pages-base | pat-env.
 */
const CLI_FIELDS = Object.freeze({
  repository: corpusRepository,
  owner: corpusOwner,
  name: corpusRepoName,
  'pages-base': corpusPagesBase,
  'pat-env': corpusPatEnvName,
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const field = CLI_FIELDS[process.argv[2]];
  if (!field) {
    process.stderr.write(`uso: node corpus-repository.mjs <${Object.keys(CLI_FIELDS).join('|')}>\n`);
    process.exit(2);
  }
  process.stdout.write(`${field()}\n`);
}
