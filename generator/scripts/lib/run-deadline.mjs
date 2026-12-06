/**
 * Due scadenze per un run di generazione (F3.A.5).
 *
 * - DURA (`hardMs`): il tetto cooperativo storico (`CREATE_ARTICLE_MAX_WALL_MS`,
 *   cap del workflow meno 60 s). Governa fact-check, traduzione, immagini e ogni
 *   run con una bozza verificata: valeva cosi' prima di F3.A.5 e non cambia.
 * - MORBIDA (`softMs`, `CREATE_ARTICLE_SOFT_WALL_MS`, default 900000): vale
 *   soltanto per APRIRE nuovi tentativi (altro topic, altra rigenerazione, anche
 *   dopo un fact-check bocciato) e solo finche' NESSUNA bozza IT e' stata
 *   VERIFICATA (gate deterministici e fact-check LLM superati). Appena una bozza
 *   e' verificata il run e' "in convergenza": la morbida smette di valere e
 *   restano la dura e il SIGTERM, cosi' un articolo gia' verificato non viene
 *   mai interrotto da questa scadenza. Se quella bozza viene poi scartata
 *   (rigetto di qualita', immagine, nuovo topic) la convergenza si azzera: il
 *   prossimo tentativo e' di nuovo lavoro non verificato.
 *
 * Perche' 900 s. La morbida di job (900 s) ferma anche le rigenerazioni dopo
 * un fact-check bocciato e i topic nuovi. Obiettivo: 30 minuti per un run senza
 * articolo, da misurare dopo il merge. Stima di partenza: ~3 minuti di setup
 * (checkout, runtime, Remote Config) piu' la morbida piu' l'ultimo ciclo non
 * verificato che puo' aprirsi un attimo prima di essa. Misure PRIMA della
 * modifica (run nazionali del 2026-12-05): un ciclo completo di nuovo topic dura
 * 10-13 minuti (selezione 2-3, generazione IT 5-7, fact-check 2-3), una
 * rigenerazione dopo fact-check bocciato 6-9; con la morbida a 23 minuti
 * l'ultimo ciclo arrivava a 38-47 minuti. Nessuna misura DOPO: il tetto di 30
 * minuti e' un obiettivo, non una garanzia.
 *
 * Il modulo e' puro: orologio e flag di stop sono iniettati, cosi' il
 * comportamento si prova senza avviare create-article.
 */

export const DEFAULT_SOFT_WALL_MS = 900_000;

/**
 * Millisecondi gia' spesi dai tentativi PRECEDENTI dello stesso job (F3.A.5).
 *
 * Il workflow lancia create-article una volta per sezione (catena nazionale:
 * `frontaliere` poi `svizzera`) e ogni processo conta la propria morbida dal
 * proprio avvio: senza questo, un run nazionale senza esito ripartiva da zero
 * alla seconda sezione e arrivava a 45-50 minuti. Il workflow non passa alcun
 * orologio (il comando dello step e' al limite dei 21.000 caratteri), ma lascia
 * i report dei tentativi gia' chiusi accanto a quello corrente, uno per
 * `create-article-run-report-<n>.json`. Il piu' vecchio `startedAt` e' l'inizio
 * del lavoro del job. Ogni anomalia (cartella assente, JSON illeggibile, data
 * non valida) vale 0: il comportamento resta quello di un processo solo.
 *
 * @param {{ reportFile?: string, attempt?: number|string, nowMs?: number, readDir: (dir: string) => string[], readText: (file: string) => string, join: (dir: string, name: string) => string, dirname: (file: string) => string }} input
 */
export function priorJobElapsedMs({ reportFile, attempt, nowMs = Date.now(), readDir, readText, join, dirname }) {
  const current = Number(attempt);
  if (!reportFile || !Number.isInteger(current) || current < 2) return 0;
  let earliest = Number.POSITIVE_INFINITY;
  try {
    const dir = dirname(reportFile);
    for (const name of readDir(dir)) {
      const m = /^create-article-run-report-(\d+)\.json$/.exec(name);
      if (!m || Number(m[1]) >= current) continue;
      let startedAt;
      try {
        startedAt = Date.parse(JSON.parse(readText(join(dir, name)))?.startedAt);
      } catch {
        continue;
      }
      if (Number.isFinite(startedAt) && startedAt <= nowMs) earliest = Math.min(earliest, startedAt);
    }
  } catch {
    return 0;
  }
  return Number.isFinite(earliest) ? nowMs - earliest : 0;
}

/** Intero positivo da env, oppure `fallback`. */
export function parseWallMs(raw, fallback) {
  const s = String(raw ?? '').trim();
  if (!/^[0-9]+$/.test(s)) return fallback;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/**
 * @param {{ startMs: number, hardMs: number, softMs?: number, now?: () => number, stopRequested?: () => boolean }} input
 */
export function createRunDeadline({
  startMs,
  hardMs,
  softMs = DEFAULT_SOFT_WALL_MS,
  now = Date.now,
  stopRequested = () => false,
}) {
  // La morbida non puo' superare la dura: con un cap corto le due coincidono.
  const effectiveSoftMs = Math.min(softMs, hardMs);
  let converging = false;
  let applied = null;

  const elapsedMs = () => now() - startMs;
  const note = (kind) => {
    if (applied === null) applied = kind;
    return true;
  };

  return {
    softMs: effectiveSoftMs,
    hardMs,
    /** Una bozza IT e' stata verificata (gate deterministici e fact-check LLM). */
    markConverging() { converging = true; },
    /** La bozza verificata e' stata scartata: il prossimo tentativo non e' piu' protetto. */
    clearConverging() { converging = false; },
    get converging() { return converging; },
    /** La scadenza dura (o un SIGTERM cooperativo): vale per ogni fase. */
    hardExceeded() {
      if (stopRequested()) return note('sigterm');
      return elapsedMs() > hardMs ? note('hard') : false;
    },
    /** Puo' aprirsi un NUOVO tentativo? `true` = no, fermarsi con esito dichiarato. */
    newAttemptBlocked() {
      if (stopRequested()) return note('sigterm');
      const elapsed = elapsedMs();
      if (elapsed > hardMs) return note('hard');
      if (!converging && elapsed > effectiveSoftMs) return note('soft');
      return false;
    },
    /**
     * Quanto tempo resta prima che `newAttemptBlocked()` diventi vero (0 se lo e' gia'): la minore fra la dura e,
     * se nessuna bozza e' verificata, la morbida. Serve a chi sta per spendere un tempo noto (una lettura di
     * rete con budget proprio) e vuole saltare PRIMA invece di scoprirlo a meta'.
     */
    remainingNewAttemptMs() {
      if (stopRequested()) return 0;
      const elapsed = elapsedMs();
      const hardLeft = hardMs - elapsed;
      const softLeft = converging ? Number.POSITIVE_INFINITY : effectiveSoftMs - elapsed;
      return Math.max(0, Math.min(hardLeft, softLeft));
    },
    /** Quale scadenza ha fermato il run (`soft`, `hard`, `sigterm`) o `null`. */
    get applied() { return applied; },
    snapshot() {
      return { softWallMs: effectiveSoftMs, hardWallMs: hardMs, draftPassedGates: converging, deadlineApplied: applied };
    },
  };
}
