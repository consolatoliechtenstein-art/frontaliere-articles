/**
 * Telemetria dei rigetti di qualita' nel run report, SOLO nomi e conteggi.
 *
 * Il run report aveva contatori (`factuality.gateRejectionsByCode`,
 * `factCheckRejectionsByCategory`) ma non il gate che ha respinto la headline:
 * il motivo esteso viveva solo nell'`attempt.log`, redatto per le run
 * signal-driven. Cosi' la misura dei rigetti dipendeva da log che per i run
 * nazionali non si leggono.
 *
 * Niente testo: ogni chiave e' un identificatore da insiemi chiusi (gate,
 * classificazione dell'originalita', nome del modello/provider), mai un frammento
 * di bozza, fonte o motivo.
 */

import { createHash } from 'node:crypto';

// `_` ammesso: `editorial_originality:<classe>` e le classificazioni (`source_restatement`,
// `missing_assessment`...) lo contengono.
const SAFE_NAME_RX = /^[A-Za-z0-9_.:/@+\-]{1,80}$/;

function safeName(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return SAFE_NAME_RX.test(text) ? text : fallback;
}

// I contatori sono oggetti semplici (il report e' JSON) ma le chiavi arrivano da
// nomi, anche `constructor`, `toString` o `__proto__`: si leggono con `Object.hasOwn`
// e si scrivono con `defineProperty`, che crea sempre una proprieta' propria (un
// assegnamento a `__proto__` cambierebbe il prototipo e `map.constructor` e' la
// funzione ereditata, non un conteggio).
function ownCount(map, key) {
  return Object.hasOwn(map, key) ? map[key] : 0;
}

function setOwn(map, key, value) {
  Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });
}

function bump(map, key, by = 1) {
  setOwn(map, key, ownCount(map, key) + by);
}

/** Il contenitore proprio di `owner[key]`, creato se manca (mai uno ereditato). */
function ownBucket(owner, key) {
  if (Object.hasOwn(owner, key) && owner[key] && typeof owner[key] === 'object') return owner[key];
  const bucket = {};
  setOwn(owner, key, bucket);
  return bucket;
}

// Rifiuto «fonte inutilizzabile»: `create-article` lo costruisce con il prefisso
// `source-unusable:` e il flag `sourceUnusable`. Il prefisso basta da solo a
// riconoscerlo anche se l'errore e' stato ricostruito e il flag perso.
const SOURCE_UNUSABLE_PREFIX_RX = /^\s*source-unusable:/i;

/**
 * Gate che dicono qualcosa sulla FONTE (indisponibile, illeggibile, identita'
 * non provata: rete, 4xx/5xx, testo non recuperabile, redirect altrove) e non
 * sulla keyword o sulla headline. Insieme CHIUSO, accanto alla tassonomia di
 * `qualityRejectGateOf`: un gate nuovo di questa classe si aggiunge qui.
 */
export const SOURCE_AVAILABILITY_GATES = new Set(['source-unusable']);

/**
 * UNICO predicato «questo rifiuto di qualita' conta come strike sulla
 * keyword?». Lo usano TUTTI i punti che assegnano strike
 * (`strikeEvergreenKeyword` nel pool cantonale non-news e nell'evergreen).
 * Non contano: il fallimento delle immagini (`imageQualityFailure`, un problema
 * del catalogo e non della keyword) e i rifiuti per fonte indisponibile o
 * illeggibile: tre errori di rete consecutivi non devono bloccare per 30 giorni
 * una keyword che non c'entra. Il rifiuto resta comunque registrato nella
 * telemetria (`recordHeadlineQualityReject`), che non passa da qui.
 */
export function qualityRejectCountsAsStrike(error) {
  if (!error) return false;
  if (error.imageQualityFailure === true) return false;
  return !SOURCE_AVAILABILITY_GATES.has(qualityRejectGateOf(error));
}

/**
 * Nome del gate che ha respinto la headline, ricavato dai marcatori
 * dell'errore (flag e prefissi fissi), non dal testo del motivo.
 * @param {Error & {sourceUnusable?: boolean, topicGateAbort?: boolean}} error
 * @returns {string}
 */
export function qualityRejectGateOf(error) {
  if (!error) return 'unknown';
  const message = String(error.message || '');
  if (error.sourceUnusable === true || SOURCE_UNUSABLE_PREFIX_RX.test(message)) return 'source-unusable';
  if (error.topicGateAbort === true || /topic-gate abort/i.test(message)) return 'topic-gate';
  if (/\[key-facts-heading\]/.test(message)) return 'key-facts-heading';
  if (/\[key-facts-specificity\]/.test(message)) return 'key-facts-specificity';
  if (/TRANSLATION_BODY_REJECT|traduzion|pending.?translation/i.test(message)) return 'translation';
  if (/originalit/i.test(message)) return 'editorial-originality';
  if (/fact-?check|fattual/i.test(message)) return 'fact-check';
  return 'other';
}

const OTHER_KIND_RX = /^[a-z][a-z0-9_-]{2,40}(?=:)/;
const MAX_OTHER_KINDS = 20;
// Oltre le 20 sigle, `__overflow__` somma soltanto: i NOMI dei prefissi aggregati
// si conservano (elenco `qualityRejectOverflowKinds`, al massimo 10) cosi' il
// runbook trova la classe da nominare in `qualityRejectGateOf`.
const MAX_OVERFLOW_KIND_NAMES = 10;
// Chiave dell'eccedenza: inizia con `_`, che `OTHER_KIND_RX` (prima lettera
// `a-z`) non puo' produrre, quindi non collide con nessuna sigla reale, nemmeno
// con un rigetto che si chiama davvero `overflow:`.
export const OTHER_KINDS_OVERFLOW_KEY = '__overflow__';

/**
 * Sigla con cui un rigetto non classificato (`other`) si lascia riconoscere,
 * senza testo: SOLO un prefisso `nome-fisso:` del messaggio (la convenzione dei
 * rigetti nuovi, per esempio `source-unusable:`), altrimenti `no-prefix`.
 * Una classe nuova che oggi finisce in `other` compare cosi' come chiave a se'
 * in `qualityRejectOtherKinds` e si vede che va nominata in `qualityRejectGateOf`.
 */
export function qualityRejectOtherKind(error) {
  const message = String(error?.message || '').trim();
  return OTHER_KIND_RX.exec(message)?.[0] || 'no-prefix';
}

/** error -> report che lo hanno gia' contato (un errore, un conteggio). */
const RECORDED_REJECTS = new WeakMap();

/**
 * Un rigetto di headline (conta EVENTI di rigetto, non headline distinte: la stessa
 * headline riprovata e respinta di nuovo conta ogni volta):
 * `qualityRejectsByGate['headline:<gate>'] += 1` e, se il
 * gate e' `other`, anche `qualityRejectOtherKinds[<sigla>] += 1` (al massimo
 * 20 sigle distinte, poi `__overflow__`, riservata).
 */
export function recordHeadlineQualityReject(report, error) {
  if (!report || typeof report !== 'object') return;
  // Lo stesso errore puo' attraversare piu' catch (quello del ciclo e poi quello
  // di primo livello che lo riceve rilanciato): si conta una volta per report.
  if (error && typeof error === 'object') {
    let seen = RECORDED_REJECTS.get(error);
    if (!seen) RECORDED_REJECTS.set(error, seen = new WeakSet());
    if (seen.has(report)) return;
    seen.add(report);
  }
  const gate = qualityRejectGateOf(error);
  recordQualityReject(report, `headline:${gate}`);
  if (gate !== 'other') return;
  const kinds = ownBucket(report, 'qualityRejectOtherKinds');
  const kind = qualityRejectOtherKind(error);
  if (Object.hasOwn(kinds, kind) || Object.keys(kinds).length < MAX_OTHER_KINDS) {
    bump(kinds, kind);
    return;
  }
  bump(kinds, OTHER_KINDS_OVERFLOW_KEY);
  const names = Object.hasOwn(report, 'qualityRejectOverflowKinds') && Array.isArray(report.qualityRejectOverflowKinds)
    ? report.qualityRejectOverflowKinds : [];
  if (!names.includes(kind) && names.length < MAX_OVERFLOW_KIND_NAMES) names.push(kind);
  setOwn(report, 'qualityRejectOverflowKinds', names);
}

/**
 * Chiave di un provider nei voti. Un identificatore ASCII fino a 80 caratteri
 * resta com'e'; altrimenti `unknown-provider-<hash>`: l'hash (16 esadecimali =
 * 64 bit di sha256 dell'identificatore, mai il testo) tiene distinti due provider
 * diversi che il filtro non riconosce, invece di accorparli in un'unica chiave.
 * L'insieme dei provider NON e' chiuso (modelli, alias e servedBy dei fallback),
 * quindi non si usa il nome letterale: con 8 esadecimali (32 bit) due nomi ignoti
 * collidono gia' attorno ai 65 mila; con 64 bit la collisione e' irrilevante.
 */
export function providerKeyOf(provider) {
  const text = typeof provider === 'string' ? provider.trim() : '';
  if (SAFE_NAME_RX.test(text)) return text;
  if (!text) return 'unknown-provider';
  return `unknown-provider-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
}

/** `qualityRejectsByGate[gate] += 1` (gate = nome, nessun testo). */
export function recordQualityReject(report, gate) {
  if (!report || typeof report !== 'object') return;
  bump(ownBucket(report, 'qualityRejectsByGate'), safeName(gate, 'other'));
}

/** `editorialVotes[provider][outcome] += 1` (provider -> esito -> conteggio). */
export function recordEditorialVote(report, provider, outcome) {
  if (!report || typeof report !== 'object') return;
  const votes = ownBucket(ownBucket(report, 'editorialVotes'), providerKeyOf(provider));
  bump(votes, safeName(outcome, 'unknown'));
}

export default { providerKeyOf, qualityRejectCountsAsStrike, qualityRejectGateOf, qualityRejectOtherKind, recordHeadlineQualityReject, recordQualityReject, recordEditorialVote };
