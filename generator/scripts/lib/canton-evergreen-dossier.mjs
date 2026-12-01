/**
 * canton-evergreen-dossier.mjs — i dossier di fatti ufficiali dei pilastri
 * evergreen cantonali (WP3.10).
 *
 * ## Il difetto
 *
 * Il ripiego evergreen di una sezione cantonale (`CANTON_EVERGREEN_SECTIONS`)
 * pescava dai 30 pilastri generici di `svizzera`. La loro fonte era una breve
 * traccia SEO con `fatti=0ch`: 19 su 21 bocciati dal topic-gate (REGOLA #0,
 * nessun fatto verificabile del cantone) e 2 dal gate YMYL (nessun link a una
 * fonte ufficiale). Run 46183980752 (generate-article-ur): pool saturo dopo 30
 * pilastri, nessun articolo. I due gate hanno ragione e restano invariati.
 *
 * ## Il contratto
 *
 * Un pilastro esiste per un cantone SOLO se ha un dossier: fatti con cifre o
 * date, ciascuno legato a una fonte ufficiale (dominio dell'amministrazione
 * federale o cantonale) con data di verifica. Il pool evergreen cantonale e'
 * composto soltanto da queste voci: senza dossier il pilastro non viene
 * generato (meglio pochi pilastri solidi). Il dossier del pilastro scelto entra
 * nella fonte evergreen (`fatti=Nch`) e nel riferimento del fact-checker, con
 * l'elenco dei link ufficiali che il gate YMYL pretende nel testo.
 *
 * Fail-closed per voce: una voce con fonte non ufficiale, non https, senza data
 * di verifica, scaduta (`maxAgeDays`) o con fatti privi di numeri e' scartata,
 * non corretta. Modulo puro: solo builtin Node, il file dati e il modulo YMYL.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isOfficialSourceUrl } from './article-ymyl-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CANTON_EVERGREEN_DOSSIERS_PATH = path.resolve(HERE, '../../data/canton-evergreen-dossiers.json');

export const MIN_FACTS_PER_ENTRY = 2;
export const MIN_FACT_CHARS = 60;
const DEFAULT_MAX_AGE_DAYS = 400;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HAS_NUMBER = /\d/;

let cachedDefault = null;

/** Il file dati del repo, letto una volta sola. */
export function loadCantonEvergreenDossierData(file = CANTON_EVERGREEN_DOSSIERS_PATH) {
  if (file === CANTON_EVERGREEN_DOSSIERS_PATH && cachedDefault) return cachedDefault;
  let data = null;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`⚠️  Dossier evergreen cantonali non leggibili (${error.message}): nessun pilastro evergreen cantonale.`);
    data = null;
  }
  if (file === CANTON_EVERGREEN_DOSSIERS_PATH) cachedDefault = data;
  return data;
}

function ageDays(isoDate, now) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  return Number.isFinite(ms) ? (now - ms) / 86_400_000 : Number.POSITIVE_INFINITY;
}

/** Verdetto su una fonte del registro: `null` se utilizzabile, altrimenti il motivo. */
function sourceProblem(id, source, { now, maxAgeDays }) {
  if (!source || typeof source !== 'object') return `fonte ${id}: voce mancante`;
  const url = String(source.url || '');
  if (!url.startsWith('https://')) return `fonte ${id}: url non https`;
  if (!isOfficialSourceUrl(url)) return `fonte ${id}: dominio non ufficiale`;
  for (const key of ['label', 'publisher', 'license']) {
    if (typeof source[key] !== 'string' || source[key].trim() === '') return `fonte ${id}: ${key} mancante`;
  }
  if (!ISO_DATE.test(String(source.verifiedAt || ''))) return `fonte ${id}: verifiedAt non ISO`;
  const age = ageDays(source.verifiedAt, now);
  if (age < -1) return `fonte ${id}: verifiedAt nel futuro`;
  if (age > maxAgeDays) return `fonte ${id}: verifica scaduta (${Math.floor(age)} giorni)`;
  return null;
}

function entryProblems(code, pillarId, entry, data, ctx) {
  const where = `${code}/${pillarId}`;
  const problems = [];
  if (!data.pillars?.[pillarId]) problems.push(`${where}: pilastro sconosciuto`);
  const facts = Array.isArray(entry?.facts) ? entry.facts : [];
  if (facts.length < MIN_FACTS_PER_ENTRY) problems.push(`${where}: servono almeno ${MIN_FACTS_PER_ENTRY} fatti`);
  let hasNumber = false;
  const seenSources = new Set();
  for (const [index, fact] of facts.entries()) {
    const text = typeof fact?.text === 'string' ? fact.text.trim() : '';
    if (text.length < MIN_FACT_CHARS) problems.push(`${where}#${index + 1}: fatto troppo breve`);
    if (HAS_NUMBER.test(text)) hasNumber = true;
    if (!HAS_NUMBER.test(text)) problems.push(`${where}#${index + 1}: fatto senza cifre o date`);
    const sourceId = fact?.source;
    if (!data.sources?.[sourceId]) {
      problems.push(`${where}#${index + 1}: fonte ${JSON.stringify(sourceId)} non registrata`);
      continue;
    }
    if (!seenSources.has(sourceId)) {
      seenSources.add(sourceId);
      const problem = sourceProblem(sourceId, data.sources[sourceId], ctx);
      if (problem) problems.push(`${where}: ${problem}`);
    }
  }
  if (facts.length > 0 && !hasNumber) problems.push(`${where}: nessun fatto con numeri`);
  return problems;
}

/**
 * Valida l'intero file dati.
 *
 * @param {object} data contenuto di canton-evergreen-dossiers.json
 * @param {{ now?: number }} [options]
 * @returns {{ errors: string[], validEntries: number }}
 */
export function validateCantonEvergreenDossiers(data, { now = Date.now() } = {}) {
  const errors = [];
  if (!data || typeof data !== 'object') return { errors: ['file dati assente o non valido'], validEntries: 0 };
  if (data.schemaVersion !== 1) errors.push('schemaVersion deve essere 1');
  const maxAgeDays = Number.isFinite(data.maxAgeDays) && data.maxAgeDays > 0 ? data.maxAgeDays : DEFAULT_MAX_AGE_DAYS;
  const ctx = { now, maxAgeDays };
  for (const [pillarId, pillar] of Object.entries(data.pillars || {})) {
    if (typeof pillar?.keyword !== 'string' || !pillar.keyword.includes('%c')) errors.push(`pilastro ${pillarId}: keyword senza segnaposto %c`);
    if (typeof pillar?.angle !== 'string' || !pillar.angle.includes('%C')) errors.push(`pilastro ${pillarId}: angle senza segnaposto %C`);
  }
  let validEntries = 0;
  for (const [code, canton] of Object.entries(data.cantons || {})) {
    if (!/^[A-Z]{2}$/.test(code)) errors.push(`cantone ${code}: codice non valido`);
    if (typeof canton?.name !== 'string' || canton.name.trim() === '') errors.push(`cantone ${code}: name mancante`);
    for (const [pillarId, entry] of Object.entries(canton?.pillars || {})) {
      const problems = entryProblems(code, pillarId, entry, data, ctx);
      if (problems.length === 0) validEntries += 1;
      errors.push(...problems);
    }
  }
  return { errors, validEntries };
}

/**
 * Le voci utilizzabili dei cantoni dati: solo quelle senza problemi.
 *
 * @param {string[]} codes codici cantone della sezione (cantone e membri)
 * @returns {Array<{ code: string, cantonName: string, pillarId: string, pillar: object, entry: object, sources: object[] }>}
 */
export function usableDossierEntries(codes, { data = loadCantonEvergreenDossierData(), now = Date.now() } = {}) {
  if (!data || typeof data !== 'object') return [];
  const maxAgeDays = Number.isFinite(data.maxAgeDays) && data.maxAgeDays > 0 ? data.maxAgeDays : DEFAULT_MAX_AGE_DAYS;
  const ctx = { now, maxAgeDays };
  const out = [];
  for (const rawCode of codes || []) {
    const code = String(rawCode || '').trim().toUpperCase();
    const canton = data.cantons?.[code];
    if (!canton) continue;
    for (const [pillarId, entry] of Object.entries(canton.pillars || {})) {
      if (entryProblems(code, pillarId, entry, data, ctx).length > 0) continue;
      const sourceIds = [...new Set(entry.facts.map((fact) => fact.source))];
      out.push({
        code,
        cantonName: canton.name,
        pillarId,
        pillar: data.pillars[pillarId],
        entry,
        sources: sourceIds.map((id) => ({ id, ...data.sources[id] })),
      });
    }
  }
  return out;
}

function fillTemplate(template, cantonName) {
  return template.split('%c').join(`canton ${cantonName}`).split('%C').join(`nel Cantone di ${cantonName}`);
}

/**
 * I temi del pool evergreen di una sezione cantonale: uno per voce con dossier.
 * Stessa forma del builder di `svizzera` (`keyword`, `angle`, `cantonCode`).
 */
export function cantonEvergreenDossierTopics(codes, options = {}) {
  return usableDossierEntries(codes, options).map(({ code, cantonName, pillarId, pillar }) => ({
    cantonCode: code,
    pillarId,
    keyword: fillTemplate(pillar.keyword, cantonName),
    angle: fillTemplate(pillar.angle, cantonName),
  }));
}

function formatDate(iso) {
  return iso;
}

/**
 * Il blocco di fatti ufficiali per una keyword evergreen cantonale; stringa
 * vuota se la keyword non ha un dossier utilizzabile.
 */
export function cantonEvergreenDossierBrief(keyword, codes, options = {}) {
  const wanted = String(keyword || '').trim();
  if (!wanted) return '';
  const entries = usableDossierEntries(codes, options);
  const hit = entries.find((item) => fillTemplate(item.pillar.keyword, item.cantonName) === wanted);
  if (!hit) return '';
  const byId = new Map(hit.sources.map((source) => [source.id, source]));
  const lines = hit.entry.facts.map((fact) => {
    const source = byId.get(fact.source);
    return `- ${fact.text.trim()} [Fonte: ${source.label}, verificata il ${formatDate(source.verifiedAt)}]`;
  });
  const links = hit.sources.map((source) => `- [${source.label}](${source.url})`);
  return [
    `DOSSIER UFFICIALE DEL CANTONE (fatti letti su fonti ufficiali e verificati: usa questi valori, attribuiscili alla fonte indicata, non aggiungere cifre o date che non sono qui; se un dato manca, descrivi la procedura e l'ufficio competente senza cifre):`,
    ...lines,
    '',
    `FONTI UFFICIALI DEL DOSSIER (l'articolo non esce senza almeno un link a una di queste nel testo, in formato [etichetta](url)):`,
    ...links,
  ].join('\n');
}
