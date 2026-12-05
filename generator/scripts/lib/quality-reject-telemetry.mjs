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

const SAFE_NAME_RX = /^[A-Za-z0-9._:/@+\-]{1,80}$/;

function safeName(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return SAFE_NAME_RX.test(text) ? text : fallback;
}

function bump(map, key, by = 1) {
  map[key] = (map[key] || 0) + by;
}

/**
 * Nome del gate che ha respinto la headline, ricavato dai marcatori
 * dell'errore (flag e prefissi fissi), non dal testo del motivo.
 * @param {Error & {sourceUnusable?: boolean, topicGateAbort?: boolean}} error
 * @returns {string}
 */
export function qualityRejectGateOf(error) {
  if (!error) return 'unknown';
  if (error.sourceUnusable === true) return 'source-unusable';
  const message = String(error.message || '');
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

/**
 * Un rigetto di headline: `qualityRejectsByGate['headline:<gate>'] += 1` e, se il
 * gate e' `other`, anche `qualityRejectOtherKinds[<sigla>] += 1` (al massimo
 * 20 sigle distinte, poi `overflow`).
 */
export function recordHeadlineQualityReject(report, error) {
  if (!report || typeof report !== 'object') return;
  const gate = qualityRejectGateOf(error);
  recordQualityReject(report, `headline:${gate}`);
  if (gate !== 'other') return;
  if (!report.qualityRejectOtherKinds || typeof report.qualityRejectOtherKinds !== 'object') report.qualityRejectOtherKinds = {};
  const kinds = report.qualityRejectOtherKinds;
  const kind = qualityRejectOtherKind(error);
  bump(kinds, kind in kinds || Object.keys(kinds).length < MAX_OTHER_KINDS ? kind : 'overflow');
}

/** `qualityRejectsByGate[gate] += 1` (gate = nome, nessun testo). */
export function recordQualityReject(report, gate) {
  if (!report || typeof report !== 'object') return;
  if (!report.qualityRejectsByGate || typeof report.qualityRejectsByGate !== 'object') report.qualityRejectsByGate = {};
  bump(report.qualityRejectsByGate, safeName(gate, 'other'));
}

/** `editorialVotes[provider][outcome] += 1` (provider -> esito -> conteggio). */
export function recordEditorialVote(report, provider, outcome) {
  if (!report || typeof report !== 'object') return;
  if (!report.editorialVotes || typeof report.editorialVotes !== 'object') report.editorialVotes = {};
  const key = safeName(provider, 'unknown-provider');
  const votes = report.editorialVotes[key] || (report.editorialVotes[key] = {});
  bump(votes, safeName(outcome, 'unknown'));
}

export default { qualityRejectGateOf, qualityRejectOtherKind, recordHeadlineQualityReject, recordQualityReject, recordEditorialVote };
