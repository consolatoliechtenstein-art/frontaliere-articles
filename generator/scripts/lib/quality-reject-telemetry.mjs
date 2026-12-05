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

export default { qualityRejectGateOf, recordQualityReject, recordEditorialVote };
