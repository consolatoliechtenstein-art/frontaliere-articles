#!/usr/bin/env node
/**
 * check-canton-evergreen-sources.mjs — raggiungibilita' e robots.txt delle
 * fonti dei dossier evergreen cantonali (WP3.10).
 *
 *   node generator/scripts/check-canton-evergreen-sources.mjs
 *
 * Per ogni fonte registrata: valida il file dati, legge robots.txt dell'host
 * con l'user-agent identificativo del crawler (`FrontaliereTicinoBot`, nessun
 * aggiramento), verifica che il percorso non sia vietato (`Disallow` per `*` o
 * per il nostro agente) e che la pagina risponda 200. Una fonte che risponde
 * 403/401 NON viene riprovata con altri header: e' un esito da riportare.
 * Esce con 1 se una fonte e' vietata o irraggiungibile.
 */
import { CANTON_SOURCE_USER_AGENT } from './lib/canton-news-sources.mjs';
import {
  loadCantonEvergreenDossierData,
  validateCantonEvergreenDossiers,
} from './lib/canton-evergreen-dossier.mjs';

const TIMEOUT_MS = 20_000;

/** Regole `Disallow`/`Allow` del gruppo `*` e di FrontaliereTicinoBot. */
export function robotsRulesFor(text) {
  const rules = [];
  let applies = false;
  let inAgents = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!inAgents) applies = false;
      inAgents = true;
      const agent = value.toLowerCase();
      if (agent === '*' || agent === 'frontaliereticinobot') applies = true;
    } else {
      inAgents = false;
      if (applies && (key === 'disallow' || key === 'allow')) rules.push({ allow: key === 'allow', path: value });
    }
  }
  return rules;
}

/** Vero se il percorso e' consentito (regola piu' lunga vince, a parita' vince Allow). */
export function robotsAllows(rules, pathname) {
  let best = null;
  for (const rule of rules) {
    if (rule.path === '') continue;
    const pattern = rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    if (!new RegExp(`^${pattern}`).test(pathname)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return !best || best.allow;
}

async function get(url, method = 'GET') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      method,
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': CANTON_SOURCE_USER_AGENT, accept: 'text/html,application/pdf;q=0.9,*/*;q=0.5' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const data = loadCantonEvergreenDossierData();
  const { errors } = validateCantonEvergreenDossiers(data);
  if (errors.length > 0) {
    console.error(`dossier non validi:\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  const robotsByHost = new Map();
  let failed = 0;
  for (const [id, source] of Object.entries(data.sources)) {
    const url = new URL(source.url);
    if (!robotsByHost.has(url.host)) {
      try {
        const res = await get(`${url.origin}/robots.txt`);
        robotsByHost.set(url.host, res.ok ? robotsRulesFor(await res.text()) : []);
      } catch {
        robotsByHost.set(url.host, []);
      }
    }
    const allowed = robotsAllows(robotsByHost.get(url.host), decodeURI(url.pathname));
    let status = 'n/d';
    try {
      const res = await get(source.url);
      status = res.status;
      await res.arrayBuffer();
    } catch (error) {
      status = `errore ${error.name}`;
    }
    const ok = allowed && status === 200;
    if (!ok) failed += 1;
    console.log(`${ok ? 'OK ' : 'KO '} ${id} robots=${allowed ? 'consentito' : 'VIETATO'} http=${status} ${url.host}`);
  }
  if (failed > 0) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
