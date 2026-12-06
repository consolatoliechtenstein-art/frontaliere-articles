/**
 * La ripresa di una bozza in attesa di traduzione non consuma piu' lo slot.
 *
 * Misura del 2026-12-04/05 su 72 slot cantonali: 25 spesi in una
 * `TRANSLATION_RESUME` non completata, 14 con la bozza rimasta incompleta; ogni
 * cantone ha 4 slot al giorno. Prima `create-article.mjs` chiudeva il run dopo
 * la ripresa (`await generateAndValidateArticle(...); return;`) e un blocco di
 * bozze a budget esaurito finalizzava `deferred` e usciva.
 *
 * ── COSA PINNA ─────────────────────────────────────────────────────────────
 *
 *   · il tetto di tempo della ripresa: predefinito, override, quota massima del
 *     budget duro, mai oltre il residuo del run;
 *   · quando proseguire con la scansione dopo una ripresa fallita;
 *   · il riconoscimento della bozza che la scansione non deve rigenerare;
 *   · la scadenza Codex di fase: restringe senza allungare, ripristina, e
 *     riapre il tier SOLO se a fermarlo e' stata la scadenza di fase (la
 *     scadenza del processo ferma il tier per il resto del processo, e una
 *     scadenza di fase a meta' run lascerebbe la scansione senza Codex);
 *   · il cablaggio in `create-article.mjs`, che non e' importabile da un test
 *     (761 KB, rete al primo import): ordine delle operazioni e assenza dei
 *     `return`/uscite che chiudevano lo slot.
 *
 * Nessuna rete e nessun Codex vero: la lane si prova con le ammissioni
 * (`beginCodexTranslationCall`) e un socket finto.
 */
import './lib/stdout-off-runner-pipe.mjs'; // stdout e' la pipe dei frame di node:test (issue 1819)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-slot-'));
const SOCKET = path.join(tmp, 'broker.sock');
fs.writeFileSync(SOCKET, '');
for (const key of [
  'FREE_TRANSLATE_CODEX_MAX_CALLS', 'FREE_TRANSLATE_CODEX_MAX_MS', 'FREE_TRANSLATE_CODEX_LANES',
  'FREE_TRANSLATE_CODEX_BATCH_MAX_TEXTS', 'FREE_TRANSLATE_CODEX_BATCH_MAX_CHARS',
]) delete process.env[key];
process.env.CODEX_AUTH_BROKER_SOCKET = SOCKET;
process.env.VITEST = '1';

const free = await import('../scripts/lib/free-translate.mjs');
const pending = await import('../scripts/lib/pending-article-translations.mjs');
const {
  setCodexTranslateCallForTests,
  setCodexTranslateProcessDeadline,
  beginCodexTranslationCall,
  getCascadeStats,
  initialTranslationDeadlineMs,
} = free;

after(() => {
  setCodexTranslateCallForTests(null);
  setCodexTranslateProcessDeadline(null);
  delete process.env.FREE_TRANSLATE_CODEX_MAX_CALLS;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CREATE_ARTICLE = fs.readFileSync(path.join(ROOT, 'generator/scripts/create-article.mjs'), 'utf8');
const FREE_TRANSLATE = fs.readFileSync(path.join(ROOT, 'generator/scripts/lib/free-translate.mjs'), 'utf8');

const HARD_WALL_MS = 2_340_000; // CREATE_ARTICLE_MAX_WALL_MS del workflow: (2400 - 60) s

// ── tetto di tempo della ripresa ───────────────────────────────────────────

test('il tetto predefinito della ripresa e di 10 minuti, ben sotto meta del budget duro', () => {
  const runStartMs = 1_000_000;
  const nowMs = runStartMs + 180_000;
  const budget = pending.resolvePendingTranslationResumeBudget({ nowMs, runStartMs, hardWallMs: HARD_WALL_MS });
  assert.equal(budget.budgetMs, 600_000);
  assert.equal(budget.deadlineMs, nowMs + 600_000);
  assert.equal(pending.PENDING_TRANSLATION_RESUME_DEFAULT_MS, 600_000);
  assert.ok(budget.budgetMs < HARD_WALL_MS * pending.PENDING_TRANSLATION_RESUME_MAX_SHARE);
});

test('un override non toglie alla scansione piu di meta del budget duro', () => {
  const runStartMs = 0;
  const budget = pending.resolvePendingTranslationResumeBudget({
    nowMs: 60_000,
    runStartMs,
    hardWallMs: HARD_WALL_MS,
    requestedMs: 3_600_000,
  });
  assert.equal(budget.budgetMs, HARD_WALL_MS / 2);
  assert.equal(budget.requestedMs, 3_600_000);
  const shorter = pending.resolvePendingTranslationResumeBudget({
    nowMs: 60_000, runStartMs, hardWallMs: HARD_WALL_MS, requestedMs: 120_000,
  });
  assert.equal(shorter.budgetMs, 120_000);
});

test('la ripresa non supera mai cio che resta del run: la deadline cooperativa non si sposta', () => {
  const runStartMs = 5_000;
  const nowMs = runStartMs + HARD_WALL_MS - 45_000;
  const budget = pending.resolvePendingTranslationResumeBudget({ nowMs, runStartMs, hardWallMs: HARD_WALL_MS });
  assert.equal(budget.budgetMs, 45_000);
  assert.equal(budget.deadlineMs, runStartMs + HARD_WALL_MS);
  const after = pending.resolvePendingTranslationResumeBudget({
    nowMs: runStartMs + HARD_WALL_MS + 10_000, runStartMs, hardWallMs: HARD_WALL_MS,
  });
  assert.equal(after.budgetMs, 0);
});

test('PENDING_TRANSLATION_RESUME_MAX_MS: solo interi positivi, il resto torna al predefinito', () => {
  assert.equal(pending.parsePendingTranslationResumeMs('120000'), 120_000);
  assert.equal(pending.parsePendingTranslationResumeMs(' 90000 '), 90_000);
  for (const raw of [undefined, null, '', 'abc', '-5', '0', '1.5', '1e6', '12 000']) {
    assert.equal(pending.parsePendingTranslationResumeMs(raw), null, `input ${JSON.stringify(raw)}`);
  }
  const budget = pending.resolvePendingTranslationResumeBudget({
    nowMs: 0, runStartMs: 0, hardWallMs: HARD_WALL_MS, requestedMs: pending.parsePendingTranslationResumeMs('abc'),
  });
  assert.equal(budget.budgetMs, 600_000);
});

test('il calcolo del tetto rifiuta ingressi non numerici invece di inventare un tempo', () => {
  assert.throws(() => pending.resolvePendingTranslationResumeBudget({ nowMs: NaN, runStartMs: 0, hardWallMs: 1000 }), TypeError);
  assert.throws(() => pending.resolvePendingTranslationResumeBudget({ nowMs: 0, runStartMs: 0, hardWallMs: 0 }), TypeError);
});

// ── scansione dopo una ripresa fallita ─────────────────────────────────────

test('dopo una ripresa fallita la scansione parte solo se resta tempo per un tentativo', () => {
  const base = { runStartMs: 0, hardWallMs: HARD_WALL_MS, minWindowMs: 120_000 };
  assert.deepEqual(
    pending.shouldScanAfterResume({ ...base, nowMs: 700_000 }),
    { scan: true, reason: 'time-available', remainingMs: HARD_WALL_MS - 700_000 },
  );
  assert.equal(pending.shouldScanAfterResume({ ...base, nowMs: HARD_WALL_MS - 120_000 }).scan, true);
  const exhausted = pending.shouldScanAfterResume({ ...base, nowMs: HARD_WALL_MS - 119_999 });
  assert.equal(exhausted.scan, false);
  assert.equal(exhausted.reason, 'time-exhausted');
  assert.equal(pending.shouldScanAfterResume({ ...base, nowMs: 700_000, softBlocked: true }).scan, false);
  assert.equal(pending.shouldScanAfterResume({ ...base, nowMs: HARD_WALL_MS + 1 }).scan, false);
});

// ── la scansione non rigenera la notizia di una bozza in attesa ────────────

function draftFor(articleId, { sourceUrl, headline, title }) {
  return {
    articleId,
    sourceUrl,
    sourceTitle: '',
    sourceContext: headline ? { headline } : {},
    data: { content: { it: { title } } },
  };
}

test('un candidato con la stessa fonte o un titolo quasi uguale e riconosciuto, uno diverso no', () => {
  const drafts = [
    draftFor('salario-minimo-ginevra', {
      sourceUrl: 'https://example.ch/notizie/salario-minimo#ft-item=42',
      headline: 'Salario minimo a Ginevra: i nuovi importi',
      title: 'Il salario minimo a Ginevra sale',
    }),
  ];
  const normalizeUrl = (value) => String(value).replace(/#.*$/u, '').toLowerCase();
  const similarity = (a, b) => (a === b ? 1 : a.includes('Cornavin') ? 0.1 : 0.9);

  assert.deepEqual(
    pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://EXAMPLE.ch/notizie/salario-minimo', headline: 'altro' }, { similarity, normalizeUrl }),
    { articleId: 'salario-minimo-ginevra', reason: 'same-source', score: 1 },
  );
  const bySimilarity = pending.findPendingDraftConflict(
    drafts,
    { sourceUrl: 'https://altra-fonte.ch/a', headline: 'Ginevra, nuovi importi del salario minimo' },
    { similarity, normalizeUrl },
  );
  assert.equal(bySimilarity.articleId, 'salario-minimo-ginevra');
  assert.equal(bySimilarity.reason, 'similar-headline');
  assert.equal(
    pending.findPendingDraftConflict(
      drafts,
      { sourceUrl: 'https://altra-fonte.ch/b', headline: 'Cantiere Cornavin: lavori fino al 2031' },
      { similarity, normalizeUrl },
    ),
    null,
  );
});

test('senza bozze, senza candidato o con la somiglianza disattivata non si scarta nulla', () => {
  const drafts = [draftFor('x', { sourceUrl: 'https://a.ch/1', headline: 'Titolo', title: 'Titolo IT' })];
  assert.equal(pending.findPendingDraftConflict([], { sourceUrl: 'https://a.ch/1', headline: 'Titolo' }, {}), null);
  assert.equal(pending.findPendingDraftConflict(drafts, null, {}), null);
  assert.equal(pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://b.ch/2', headline: 'Titolo' }, { similarity: null }), null);
  // Con la stessa fonte vale anche senza titolo.
  assert.equal(pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://a.ch/1' }, { similarity: null }).reason, 'same-source');
});

// ── scadenza Codex di fase ─────────────────────────────────────────────────

test('senza la scadenza di fase, una scadenza vicina ferma il tier Codex per il resto del processo', () => {
  setCodexTranslateCallForTests(null);
  try {
    setCodexTranslateProcessDeadline(Date.now() + 10_000);
    assert.equal(beginCodexTranslationCall(), null);
    assert.match(getCascadeStats().codexTranslation.stopReason, /scadenza del processo/u);
    // Anche riallargando la scadenza il tier resta fermo: e' il rischio che la
    // ripresa con un tetto proprio non deve scaricare sulla scansione.
    setCodexTranslateProcessDeadline(Date.now() + 600_000);
    assert.equal(beginCodexTranslationCall(), null);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('la scadenza di fase che scade riapre il tier: la scansione ritrova Codex', async () => {
  setCodexTranslateCallForTests(null);
  const far = Date.now() + 600_000;
  setCodexTranslateProcessDeadline(far, { recoveryReserveMs: 120_000, recoveryReserveCalls: 6 });
  try {
    const result = await free.withCodexTranslateScopedDeadline(Date.now() + 10_000, async () => {
      assert.equal(beginCodexTranslationCall(), null, 'dentro la fase la scadenza e vicina');
      assert.match(getCascadeStats().codexTranslation.stopReason, /scadenza del processo/u);
      return 'esito';
    });
    assert.equal(result, 'esito');
    assert.equal(getCascadeStats().codexTranslation.stopReason, '');
    const admission = beginCodexTranslationCall();
    assert.ok(admission, 'dopo la fase il tier deve ammettere di nuovo una chiamata');
    admission.finish();
    // La scadenza del processo e le sue riserve sono tornate quelle di prima.
    assert.equal(initialTranslationDeadlineMs(), far - 120_000);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('la scadenza di fase non allunga mai quella del processo', async () => {
  setCodexTranslateCallForTests(null);
  const near = Date.now() + 300_000;
  setCodexTranslateProcessDeadline(near, { recoveryReserveMs: 120_000 });
  try {
    await free.withCodexTranslateScopedDeadline(near + 900_000, async () => {
      assert.equal(initialTranslationDeadlineMs(), near - 120_000);
    });
    await free.withCodexTranslateScopedDeadline(near - 100_000, async () => {
      assert.equal(initialTranslationDeadlineMs(), near - 100_000 - 120_000);
    });
    assert.equal(initialTranslationDeadlineMs(), near - 120_000);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('uno stop che non e la scadenza di fase resta: budget di chiamate, quota, fallimenti sono del processo', async () => {
  setCodexTranslateCallForTests(null);
  process.env.FREE_TRANSLATE_CODEX_MAX_CALLS = '1';
  setCodexTranslateProcessDeadline(Date.now() + 600_000);
  try {
    await free.withCodexTranslateScopedDeadline(Date.now() + 300_000, async () => {
      const first = beginCodexTranslationCall();
      assert.ok(first);
      first.finish();
      assert.equal(beginCodexTranslationCall(), null);
    });
    assert.match(getCascadeStats().codexTranslation.stopReason, /budget di 1 chiamate/u);
    assert.equal(beginCodexTranslationCall(), null, 'il budget del processo non si riapre con la fine della fase');
  } finally {
    delete process.env.FREE_TRANSLATE_CODEX_MAX_CALLS;
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('un tier gia fermato dalla scadenza prima della fase non viene riaperto dalla fase', async () => {
  setCodexTranslateCallForTests(null);
  setCodexTranslateProcessDeadline(Date.now() + 10_000);
  try {
    assert.equal(beginCodexTranslationCall(), null);
    await free.withCodexTranslateScopedDeadline(Date.now() + 5_000, async () => {});
    assert.match(getCascadeStats().codexTranslation.stopReason, /scadenza del processo/u);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('la scadenza cambiata durante la fase (SIGTERM cooperativo) non viene disfatta', async () => {
  setCodexTranslateCallForTests(null);
  setCodexTranslateProcessDeadline(Date.now() + 600_000);
  const stopAt = Date.now();
  try {
    await free.withCodexTranslateScopedDeadline(Date.now() + 300_000, async () => {
      setCodexTranslateProcessDeadline(stopAt);
    });
    assert.ok(initialTranslationDeadlineMs() <= Date.now(), 'lo stop cooperativo deve restare in vigore');
    assert.equal(beginCodexTranslationCall(), null);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('la fase ripristina scadenza e riserve anche quando run lancia', async () => {
  setCodexTranslateCallForTests(null);
  const far = Date.now() + 600_000;
  setCodexTranslateProcessDeadline(far, { recoveryReserveMs: 120_000 });
  try {
    await assert.rejects(
      free.withCodexTranslateScopedDeadline(Date.now() + 60_000, async () => { throw new Error('boom'); }),
      /boom/u,
    );
    assert.equal(initialTranslationDeadlineMs(), far - 120_000);
    // Senza scadenza valida la funzione e trasparente.
    assert.equal(await free.withCodexTranslateScopedDeadline(null, async () => 7), 7);
    await assert.rejects(() => free.withCodexTranslateScopedDeadline(Date.now() + 1000, null), TypeError);
  } finally {
    setCodexTranslateProcessDeadline(null);
    setCodexTranslateCallForTests(null);
  }
});

test('lo sblocco usa lo stesso motivo che la sezione Codex scrive in _stopCodex', () => {
  const reason = free.CODEX_PROCESS_DEADLINE_STOP_REASON;
  const writes = FREE_TRANSLATE.split(`_stopCodex('${reason}')`).length - 1;
  assert.equal(writes, 2, 'i due punti di ammissione devono usare il motivo che lo sblocco riconosce');
});

// ── cablaggio in create-article.mjs ────────────────────────────────────────

const RESUME_START = CREATE_ARTICLE.indexOf('TRANSLATION_RESUME section=${SECTION_NAME}');
const SCAN_MARKER = CREATE_ARTICLE.indexOf('// ── Auto-scan mode: no URL provided');
const RESUME_BLOCK = CREATE_ARTICLE.slice(CREATE_ARTICLE.lastIndexOf('if (!DRY_RUN_SCAN && PENDING_TRANSLATION_DIR && !url) {', RESUME_START), SCAN_MARKER);

test('la ripresa non chiude piu il run: dopo di lei la scansione resta raggiungibile', () => {
  assert.ok(RESUME_START > 0 && SCAN_MARKER > RESUME_START, 'blocco di ripresa non trovato');
  // Prima: `await generateAndValidateArticle(claimedDraft.sourceUrl, retryContext); return;`
  assert.doesNotMatch(RESUME_BLOCK, /await generateAndValidateArticle\(/u);
  assert.match(RESUME_BLOCK, /const resume = await resumePendingTranslationDraft\(claimedDraft, retryContext\);\s+if \(resume\.published\) return;/u);
  // I soli `return` ammessi: articolo pubblicato, e scansione senza tempo
  // (con uscita dichiarata e stesso esito di prima).
  const returns = RESUME_BLOCK.match(/\breturn;/gu) || [];
  assert.equal(returns.length, 2);
  const noScan = RESUME_BLOCK.slice(RESUME_BLOCK.indexOf('if (!afterResume.scan) {'));
  assert.match(noScan, /finalizeRunReport\('deferred'[\s\S]*await exitAfterFlush\(EXIT_NO_ARTICLE_DECLARED\);\s+return;/u);
});

test('claim su disco prima della ripresa; bozze riservate caricate dopo, a scansione imminente', () => {
  const claim = RESUME_BLOCK.indexOf('writePendingTranslationDraft(PENDING_TRANSLATION_DIR, SECTION_NAME, claimedDraft)');
  const resumeCall = RESUME_BLOCK.indexOf('await resumePendingTranslationDraft(');
  const outcome = RESUME_BLOCK.indexOf('shouldScanAfterResume({');
  const reserve = RESUME_BLOCK.indexOf('_pendingDraftsReservedForScan = [');
  assert.ok(claim >= 0 && resumeCall > claim, 'la claim durevole deve precedere ogni chiamata della ripresa');
  assert.ok(outcome > resumeCall && reserve > outcome, 'le bozze riservate si leggono dopo l\'esito della ripresa');
  assert.match(RESUME_BLOCK, /RUN_REPORT\.notes\.push\(resumeNote\)/u);
  assert.match(RESUME_BLOCK, /TRANSLATION_RESUME_OUTCOME section=/u);
});

test('il tetto di tempo, la classificazione dell\'esito e il ripristino della scadenza stanno nella ripresa', () => {
  const start = CREATE_ARTICLE.indexOf('async function resumePendingTranslationDraft(');
  const end = CREATE_ARTICLE.indexOf('async function main() {', start);
  assert.ok(start > 0 && end > start);
  const body = CREATE_ARTICLE.slice(start, end);
  assert.match(body, /resolvePendingTranslationResumeBudget\(\{[\s\S]*runStartMs: RUN_START_MS,[\s\S]*hardWallMs: RUN_WALL_BUDGET_MS,/u);
  assert.match(body, /parsePendingTranslationResumeMs\(process\.env\.PENDING_TRANSLATION_RESUME_MAX_MS\)/u);
  assert.match(body, /withCodexTranslateScopedDeadline\(\s*budget\.deadlineMs,\s*\(\) => generateAndValidateArticle\(claimedDraft\.sourceUrl, retryContext\),?\s*\)/u);
  assert.match(body, /Math\.min\(previousBodyDeadlineMs, budget\.deadlineMs\)/u);
  // La classificazione e' quella pura e testata: causa, stop Codex, tetto di tempo.
  assert.match(body, /classifyPendingResumeEnd\(error, \{[\s\S]*isQuotaExhausted: isQuotaExhaustedError,[\s\S]*codexStopReason,[\s\S]*phaseDeadlineStopReason: CODEX_PROCESS_DEADLINE_STOP_REASON,[\s\S]*pastInitialStop: Date\.now\(\) >= initialStopMs,[\s\S]*wallExceeded: wallBudgetExceeded\(\)/u);
  // Lo stop Codex si legge DOPO la fase, quando la scadenza di fase e' gia' riaperta.
  assert.ok(body.indexOf('getCascadeStats().codexTranslation?.stopReason') > body.indexOf('await withCodexTranslateScopedDeadline('));
  // Se non e' un esito della bozza si rilancia, senza ripulire ne' proseguire.
  const rethrow = body.indexOf('throw error;');
  const cleanup = body.indexOf('restoreResumeResidue(residueSnapshot)');
  const ended = body.indexOf('return { published: false');
  assert.ok(rethrow > 0 && cleanup > rethrow && ended > cleanup, 'rilancio, poi pulizia, poi esito che prosegue');
  assert.match(body, /if \(!ending\.resume\) \{[\s\S]*throw error;\s+\}/u);
  // Il SIGTERM cooperativo imposta la propria scadenza: non si disfa.
  assert.match(body, /if \(_pendingBodyCodexDeadlineMs === appliedBodyDeadlineMs\) _pendingBodyCodexDeadlineMs = previousBodyDeadlineMs;/u);
  // La fotografia dei residui si prende prima di ogni lavoro della ripresa.
  const snapshot = body.indexOf('captureResumeResidueSnapshot({');
  assert.ok(snapshot > 0 && snapshot < body.indexOf('await withCodexTranslateScopedDeadline('));
  for (const target of ['data/generated-image-registry.json', 'data/editorial-image-registry.json', 'public/images/blog', 'public/images/generated', 'content/image-credits/blog']) {
    assert.ok(body.includes(`resolve('${target}')`), `manca ${target} nella fotografia dei residui`);
  }
});

test('la scansione salta il candidato che una bozza in attesa gia copre, senza contarlo come tentativo', () => {
  const guard = CREATE_ARTICLE.indexOf('findPendingDraftConflict(\n      _pendingDraftsReservedForScan,');
  const fetch = CREATE_ARTICLE.indexOf('const pageContent = await fetchPageContent(url, sourceContext);', guard);
  assert.ok(guard > 0 && fetch > guard, 'il controllo deve precedere ogni fetch e ogni chiamata ai provider');
  assert.match(CREATE_ARTICLE, /if \(!pendingTranslationDraft && _pendingDraftsReservedForScan\.length > 0\) \{/u);
  assert.match(CREATE_ARTICLE, /err\.duplicateSourceContent = true;\s+err\.pendingDraftConflict = conflict;/u);
  assert.match(CREATE_ARTICLE, /DUPLICATO: la fonte o il titolo coincidono con la bozza in attesa di traduzione/u);
  assert.match(CREATE_ARTICLE, /if \(isDuplicate && e\.duplicateSourceContent\) \{\s+if \(e\.pendingDraftConflict\) \{/u);
});

test('restano il tetto di tentativi e il blocco di una traduzione incompleta nella scansione', () => {
  assert.equal(pending.MAX_PENDING_TRANSLATION_ATTEMPTS, 3);
  // Una traduzione incompleta di un candidato NUOVO continua a chiudere il run:
  // la catena dei provider e' rotta, e un altro candidato spenderebbe altro.
  assert.ok((CREATE_ARTICLE.match(/if \(e\?\.pendingTranslationIncomplete\) throw e;/gu) || []).length >= 3);
});

// ── fine della ripresa: guasto dei provider contro esito della bozza ───────

const DEADLINE_REASON = free.CODEX_PROCESS_DEADLINE_STOP_REASON;

function incomplete(cause) {
  const error = new Error('Traduzione incompleta per x: en.body1', cause ? { cause } : undefined);
  error.qualityReject = true;
  error.pendingTranslationIncomplete = true;
  return error;
}

function exhausted({ deadlineBeforeCascade = false, transient = true } = {}) {
  const error = new Error('All AI models failed');
  error.code = 'ALL_MODELS_EXHAUSTED';
  error.deadlineExpiredBeforeCascade = deadlineBeforeCascade;
  error.transientExhaustion = transient;
  return error;
}

test('traduzione incompleta per i soli campi: la ripresa e finita e la scansione prosegue', () => {
  const pendingBodies = Object.assign(new Error('Traduzioni body pendenti'), { pendingBodyTranslations: [{ locale: 'en', field: 'body1' }] });
  assert.deepEqual(
    pending.classifyPendingResumeEnd(incomplete(pendingBodies), { codexStopReason: '' }),
    { resume: true, reason: 'translation-incomplete' },
  );
  assert.deepEqual(pending.classifyPendingResumeEnd(incomplete(null), {}), { resume: true, reason: 'translation-incomplete' });
});

test('traduzione incompleta perche i provider sono a terra: si rilancia, la scansione ripeterebbe il guasto', () => {
  const quotaMessage = Object.assign(new Error('Daily quota exceeded for model'), {});
  const isQuotaExhausted = (entry) => /daily quota/iu.test(String(entry?.message || ''));
  for (const cause of [exhausted(), quotaMessage, incomplete(exhausted())]) {
    const outcome = pending.classifyPendingResumeEnd(incomplete(cause), { isQuotaExhausted, phaseDeadlineStopReason: DEADLINE_REASON });
    assert.deepEqual(outcome, { resume: false, reason: 'provider-exhausted' });
  }
  // La causa puo stare piu in fondo nella catena.
  const nested = incomplete(Object.assign(new Error('wrapper'), { cause: exhausted() }));
  assert.equal(pending.classifyPendingResumeEnd(nested, {}).resume, false);
  // Una causa che e il tetto di tempo (nessun provider chiamato) non e un guasto.
  assert.equal(pending.classifyPendingResumeEnd(incomplete(exhausted({ deadlineBeforeCascade: true })), {}).resume, true);
});

test('tier Codex fermato da budget, quota o fallimenti: si rilancia; dalla sola scadenza di fase no', () => {
  for (const codexStopReason of ['budget di 40 chiamate esaurito (FREE_TRANSLATE_CODEX_MAX_CALLS)', '3 fallimenti consecutivi', 'quota esaurita (429)']) {
    assert.deepEqual(
      pending.classifyPendingResumeEnd(incomplete(null), { codexStopReason, phaseDeadlineStopReason: DEADLINE_REASON }),
      { resume: false, reason: 'codex-stopped' },
      codexStopReason,
    );
  }
  assert.equal(
    pending.classifyPendingResumeEnd(incomplete(null), { codexStopReason: DEADLINE_REASON, phaseDeadlineStopReason: DEADLINE_REASON }).resume,
    true,
  );
});

test('resume-time-limit solo se nessun provider e stato chiamato prima della scadenza', () => {
  const base = { pastInitialStop: true, wallExceeded: false, phaseDeadlineStopReason: DEADLINE_REASON };
  assert.deepEqual(
    pending.classifyPendingResumeEnd(exhausted({ deadlineBeforeCascade: true }), base),
    { resume: true, reason: 'resume-time-limit' },
  );
  // Una quota esaurita appena dopo lo stop iniziale ha chiamato i provider: non e un tetto di tempo.
  assert.equal(pending.classifyPendingResumeEnd(exhausted({ deadlineBeforeCascade: false }), base).resume, false);
  // Prima dello stop iniziale, o a deadline cooperativa del run superata, no.
  assert.equal(pending.classifyPendingResumeEnd(exhausted({ deadlineBeforeCascade: true }), { ...base, pastInitialStop: false }).resume, false);
  assert.equal(pending.classifyPendingResumeEnd(exhausted({ deadlineBeforeCascade: true }), { ...base, wallExceeded: true }).resume, false);
  // E con il tier Codex fermato per altro, si rilancia.
  assert.equal(pending.classifyPendingResumeEnd(exhausted({ deadlineBeforeCascade: true }), { ...base, codexStopReason: 'budget di 1 chiamate esaurito' }).resume, false);
});

test('rigetto di qualita e duplicato proseguono; ogni altro errore risale', () => {
  assert.deepEqual(pending.classifyPendingResumeEnd(new Error('x'), { isQualityReject: true }), { resume: true, reason: 'quality-reject' });
  assert.deepEqual(pending.classifyPendingResumeEnd(new Error('x'), { isDuplicate: true }), { resume: true, reason: 'duplicate' });
  assert.deepEqual(pending.classifyPendingResumeEnd(new Error('x'), {}), { resume: false, reason: 'not-a-draft-outcome' });
  assert.deepEqual(pending.classifyPendingResumeEnd(null, {}), { resume: false, reason: 'not-a-draft-outcome' });
});

test('la catena delle cause e limitata e non cicla', () => {
  const a = new Error('a');
  const b = new Error('b', { cause: a });
  a.cause = b;
  assert.equal(pending.errorCauseChain(b).length, 2);
  let deep = new Error('0');
  for (let i = 1; i < 20; i += 1) deep = new Error(String(i), { cause: deep });
  assert.equal(pending.errorCauseChain(deep).length, 5);
});

// ── somiglianza dei titoli: la containment solo con titoli abbastanza lunghi ─

test('un titolo di un solo token distintivo non e la stessa notizia di un titolo piu lungo che lo contiene', () => {
  const short = 'Lugano';
  const long = 'Lugano, ospedale: nuovo reparto di cardiologia';
  assert.ok(pending.pendingDraftHeadlineSimilarity(short, long) < pending.PENDING_DRAFT_HEADLINE_SIMILARITY);
  assert.ok(pending.pendingDraftHeadlineSimilarity('Lugano ospedale', long) < pending.PENDING_DRAFT_HEADLINE_SIMILARITY, 'due token: ancora Jaccard');
  const draft = [draftFor('lugano-reparto', { sourceUrl: 'https://a.ch/1', headline: long, title: long })];
  assert.equal(pending.findPendingDraftConflict(draft, { sourceUrl: 'https://b.ch/2', headline: short }), null);
});

test('due titoli brevi che condividono solo «Lugano» non sono la stessa notizia: il limite vale anche per il Jaccard', () => {
  // Rilievo della review: prima il Jaccard restava 1 per due titoli generici con lo stesso unico token distintivo.
  const pairs = [
    ['Lugano: ecco cosa sapere', 'Lugano, tutto quello che c\'e\' da sapere'],
    ['Lugano oggi', 'Lugano, la notizia di oggi'],
    ['Lugano', 'Lugano'],
  ];
  for (const [a, b] of pairs) {
    // Senza il limite (come i segnali Trends) il punteggio sarebbe pieno: il caso e' reale.
    assert.equal(pending.headlineSimilarity(a, b, { minContainmentTokens: 0 }), 1, `${a} | ${b}`);
    assert.equal(pending.headlineSimilarity(a, b), 0, `${a} | ${b}`);
    assert.ok(pending.pendingDraftHeadlineSimilarity(a, b) < pending.PENDING_DRAFT_HEADLINE_SIMILARITY, `${a} | ${b}`);
    assert.ok(pending.pendingDraftHeadlineSimilarity(b, a) < pending.PENDING_DRAFT_HEADLINE_SIMILARITY, `${b} | ${a}`);
  }
  // La bozza in attesa con un titolo breve non scarta una notizia con fonte diversa.
  const drafts = [draftFor('lugano-breve', { sourceUrl: 'https://a.ch/1', headline: 'Lugano oggi', title: 'Lugano oggi' })];
  assert.equal(pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://b.ch/2', headline: 'Lugano, la notizia di oggi' }), null);
  // La stessa fonte resta un conflitto, qualunque sia il titolo.
  assert.equal(pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://a.ch/1', headline: 'Lugano, la notizia di oggi' })?.reason, 'same-source');
  // Con i segnali Trends (limite a 0) il comportamento di prima resta.
  assert.equal(pending.headlineSimilarity('Lugano', 'Lugano', { minContainmentTokens: 0 }), 1);
});

test('con almeno 3 token distintivi la containment vale: il titolo breve contenuto in quello lungo e la stessa notizia', () => {
  const short = 'Ospedale Lugano reparto cardiologia';
  const long = 'Lugano, ospedale: nuovo reparto di cardiologia aperto ai frontalieri';
  assert.ok(pending.pendingDraftHeadlineSimilarity(short, long) >= pending.PENDING_DRAFT_HEADLINE_SIMILARITY);
  const draft = [draftFor('lugano-reparto', { sourceUrl: 'https://a.ch/1', headline: long, title: long })];
  const conflict = pending.findPendingDraftConflict(draft, { sourceUrl: 'https://b.ch/2', headline: short });
  assert.equal(conflict?.reason, 'similar-headline');
  // Titoli senza relazione restano distinti.
  assert.ok(pending.pendingDraftHeadlineSimilarity('Cantiere Cornavin Ginevra lavori 2031', long) < 0.3);
  assert.equal(pending.pendingDraftHeadlineSimilarity('', long), 0);
});

// ── residui di una ripresa fallita ─────────────────────────────────────────

test('la pulizia riporta registri e directory immagini allo stato di prima della ripresa', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'residue-'));
  const registry = path.join(root, 'registry.json');
  const editorial = path.join(root, 'editorial.json');
  const queue = path.join(root, 'queue.json');
  const images = path.join(root, 'images');
  const credits = path.join(root, 'credits');
  fs.mkdirSync(images);
  fs.writeFileSync(registry, '{"assets":[1]}');
  fs.writeFileSync(queue, '{"items":[]}');
  fs.writeFileSync(path.join(images, 'preesistente.webp'), 'vecchia');
  const snapshot = pending.captureResumeResidueSnapshot({ files: [registry, editorial, queue], directories: [images, credits] });

  // La ripresa che fallisce DOPO la copertina: immagine nuova, registro cambiato,
  // registro editoriale e credito nati, coda cambiata.
  fs.writeFileSync(path.join(images, 'orfana.webp'), 'nuova');
  fs.writeFileSync(registry, '{"assets":[1,2]}');
  fs.writeFileSync(editorial, '{"assets":[9]}');
  fs.writeFileSync(queue, '{"items":[{"id":"x"}]}');
  fs.mkdirSync(credits);
  fs.writeFileSync(path.join(credits, 'orfana.json'), '{}');

  const cleaned = pending.restoreResumeResidue(snapshot);
  assert.equal(fs.readFileSync(registry, 'utf8'), '{"assets":[1]}');
  assert.equal(fs.readFileSync(queue, 'utf8'), '{"items":[]}');
  assert.equal(fs.existsSync(editorial), false);
  assert.equal(fs.existsSync(path.join(images, 'orfana.webp')), false);
  assert.equal(fs.existsSync(path.join(credits, 'orfana.json')), false);
  assert.equal(fs.readFileSync(path.join(images, 'preesistente.webp'), 'utf8'), 'vecchia', 'cio che c era non si tocca');
  assert.equal(cleaned.removed.length, 3);
  assert.equal(cleaned.restored.length, 2);
  // Idempotente: una seconda pulizia non trova niente.
  assert.deepEqual(pending.restoreResumeResidue(snapshot), { removed: [], restored: [] });
});

test('una copertina che sovrascrive un path esistente torna ai byte A dopo il rollback, in modo idempotente', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'residue-overwrite-'));
  const images = path.join(root, 'images');
  fs.mkdirSync(images);
  const cover = path.join(images, 'esistente.webp');
  fs.writeFileSync(cover, 'byte-A');
  const snapshot = pending.captureResumeResidueSnapshot({ files: [], directories: [images] });
  assert.equal(pending.recordResumeResidueOverwrite(snapshot, cover), true);
  fs.writeFileSync(cover, 'byte-B');
  // Un secondo materialize sullo stesso path non rifotografa i byte nuovi.
  assert.equal(pending.recordResumeResidueOverwrite(snapshot, cover), false);
  const cleaned = pending.restoreResumeResidue(snapshot);
  assert.equal(fs.readFileSync(cover, 'utf8'), 'byte-A');
  assert.deepEqual(cleaned.restored, [cover]);
  assert.deepEqual(pending.restoreResumeResidue(snapshot), { removed: [], restored: [] });
  // Un path che non esiste non si registra: lo toglie il confronto per nome.
  assert.equal(pending.recordResumeResidueOverwrite(snapshot, path.join(images, 'nuova.webp')), false);
  // Cablaggio: il rename della copertina registra prima i byte, e la fotografia vale solo durante la ripresa.
  const source = CREATE_ARTICLE;
  assert.ok(source.indexOf('recordResumeResidueOverwrite(_resumeResidueSnapshot, destination)')
    < source.indexOf('renameSync(result.filePath, destination)'));
  assert.match(source, /_resumeResidueSnapshot = residueSnapshot;/);
  assert.match(source, /_resumeResidueSnapshot = null;/);
});

test('senza residui la pulizia non scrive nulla', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'residue-clean-'));
  const registry = path.join(root, 'registry.json');
  fs.writeFileSync(registry, 'x');
  const before = fs.statSync(registry).mtimeMs;
  const snapshot = pending.captureResumeResidueSnapshot({ files: [registry], directories: [path.join(root, 'assenti')] });
  assert.deepEqual(pending.restoreResumeResidue(snapshot), { removed: [], restored: [] });
  assert.equal(fs.statSync(registry).mtimeMs, before);
});

test('testata: «Titolo — RSI» si toglie, «Titolo — RSI A2» no, e il segmento di un altra rubrica resta nel titolo', () => {
  const sources = ['rsi.ch'];
  for (const alias of ['RSI', 'RSI News', 'rsi.ch', 'RSI Notizie', 'rsi']) {
    assert.equal(pending.stripNewsSourceSuffix(`${TITLE} — ${alias}`, sources), TITLE, alias);
  }
  assert.equal(pending.stripNewsSourceSuffix(`${TITLE} — RSI A2`, sources), `${TITLE} — RSI A2`);
  // Un nome pieno di un'altra testata nota si toglie solo se e' nella lista.
  assert.equal(pending.stripNewsSourceSuffix(`${TITLE} — Corriere del Ticino`, sources), `${TITLE} — Corriere del Ticino`);
  // Elenco chiuso: la derivazione e' esplicita e non apre prefissi.
  const aliases = pending.sourceAliasKeys(new Set(['rsi']));
  assert.deepEqual([...aliases].sort(), ['rsi', 'rsinews', 'rsinotizie', 'rsionline']);
  // Il segmento resta nel titolo: i token «rsi» e «a2» partecipano al confronto e non
  // vengono tolti come se fossero la testata.
  const a = 'Salario minimo Ginevra nuovi importi — RSI A2';
  const b = 'Salario minimo Ginevra nuovi importi per i frontalieri del Ticino dal 2027 — RSI Lugano';
  assert.equal(pending.stripNewsSourceSuffix(a, sources), a);
  assert.equal(pending.stripNewsSourceSuffix(b, sources), b);
  assert.ok(pending.headlineSimilarity(`Salario minimo Ginevra — RSI A2`, 'Affitti Lugano aumentano — RSI Lugano', { sources }) < 0.72);
});

test('crediti delle copertine: una ripresa fallita dopo aver sovrascritto, cancellato e creato un credito riporta ogni byte', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'residue-credits-'));
  const credits = path.join(root, 'credits');
  fs.mkdirSync(credits);
  const original = {
    'articolo-a.json': Buffer.from('{"cover":"a","author":"Autore \u00e8"}\n'),
    'articolo-b.json': Buffer.from([0x7b, 0x22, 0x62, 0x22, 0xc3, 0xa8, 0x7d, 0x0a]),
    'articolo-c.json': Buffer.from('{"cover":"c"}\n'),
  };
  for (const [name, bytes] of Object.entries(original)) fs.writeFileSync(path.join(credits, name), bytes);
  const snapshot = pending.captureResumeResidueSnapshot({ contentDirectories: [credits] });
  // Il tentativo: sovrascrive un credito, ne cancella un altro, ne crea uno nuovo.
  fs.writeFileSync(path.join(credits, 'articolo-a.json'), '{"cover":"a","author":"ALTRO"}');
  fs.rmSync(path.join(credits, 'articolo-b.json'));
  fs.writeFileSync(path.join(credits, 'nuovo.json'), '{}');
  const cleaned = pending.restoreResumeResidue(snapshot);
  const names = fs.readdirSync(credits).sort();
  assert.deepEqual(names, Object.keys(original).sort(), 'stesso insieme di file di prima');
  for (const [name, bytes] of Object.entries(original)) {
    assert.ok(fs.readFileSync(path.join(credits, name)).equals(bytes), `${name}: byte identici`);
  }
  assert.deepEqual(cleaned.removed, [path.join(credits, 'nuovo.json')]);
  assert.deepEqual(cleaned.restored.map((file) => path.basename(file)).sort(), ['articolo-a.json', 'articolo-b.json']);
  // Nessun temporaneo lasciato e pulizia idempotente.
  assert.equal(fs.readdirSync(credits).some((name) => name.endsWith('.tmp') || name.includes('.restore-')), false);
  assert.deepEqual(pending.restoreResumeResidue(snapshot), { removed: [], restored: [] });
});

test('crediti delle copertine: directory assente in partenza, creata dal tentativo, torna senza file', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'residue-credits-absent-'));
  const credits = path.join(root, 'credits');
  const snapshot = pending.captureResumeResidueSnapshot({ contentDirectories: [credits] });
  fs.mkdirSync(credits);
  fs.writeFileSync(path.join(credits, 'orfano.json'), '{}');
  const cleaned = pending.restoreResumeResidue(snapshot);
  assert.deepEqual(fs.readdirSync(credits), []);
  assert.equal(cleaned.removed.length, 1);
  // Directory cancellata del tutto dopo la fotografia: i file si ricreano insieme alla directory.
  fs.writeFileSync(path.join(credits, 'x.json'), 'x');
  const snap2 = pending.captureResumeResidueSnapshot({ contentDirectories: [credits] });
  fs.rmSync(credits, { recursive: true });
  pending.restoreResumeResidue(snap2);
  assert.equal(fs.readFileSync(path.join(credits, 'x.json'), 'utf8'), 'x');
});

test('il cablaggio fotografa i crediti con i byte (contentDirectories), non i soli nomi', () => {
  const start = CREATE_ARTICLE.indexOf('const residueSnapshot = captureResumeResidueSnapshot({');
  const end = CREATE_ARTICLE.indexOf('_resumeResidueSnapshot = residueSnapshot;', start);
  assert.ok(start > 0 && end > start);
  const body = CREATE_ARTICLE.slice(start, end);
  assert.match(body, /contentDirectories: \[\s*resolve\('content\/image-credits\/blog'\),\s*\],/u);
  assert.doesNotMatch(body.slice(0, body.indexOf('contentDirectories')), /image-credits/u);
});

// ── cablaggio dei punti 1 e 5 ──────────────────────────────────────────────

test('i cicli non-news ed evergreen saltano la bozza in attesa senza ban ne strike, prima del ramo duplicato', () => {
  const nonNewsStart = CREATE_ARTICLE.indexOf("console.error(`\\n📝 Argomento non-news ${topic.id}");
  assert.ok(nonNewsStart > 0, 'manca il ramo non-news');
  const nonNewsCatch = CREATE_ARTICLE.slice(CREATE_ARTICLE.lastIndexOf('} catch (e) {', nonNewsStart), CREATE_ARTICLE.indexOf('_appendEvergreenRejected(tracker, topic.keyword', nonNewsStart));
  assert.ok(nonNewsCatch.indexOf('e?.pendingDraftConflict') < nonNewsCatch.indexOf('isDuplicateError(e)'));
  assert.match(nonNewsCatch, /if \(e\?\.pendingDraftConflict\) \{[\s\S]*attempt--;\s+continue;\s+\}/u);
  assert.doesNotMatch(nonNewsCatch.slice(0, nonNewsCatch.indexOf('continue;')), /_appendEvergreenRejected|_strikeEvergreenKeyword/u);

  const evStart = CREATE_ARTICLE.indexOf('const pendingDraftConflict = Boolean(e?.pendingDraftConflict);');
  assert.ok(evStart > 0, 'manca il ramo evergreen');
  const evCatch = CREATE_ARTICLE.slice(evStart, CREATE_ARTICLE.indexOf('// Find next safe keyword we haven\'t tried yet', evStart));
  assert.match(evCatch, /if \(isDuplicate && !pendingDraftConflict\) captureDuplicateReasons\(e\.message\);/u);
  assert.match(evCatch, /if \(pendingDraftConflict\) attempt--;/u);
  // Il ban (`rememberConfirmedEvergreenDuplicate`, che scrive il ledger fra un run e l'altro) e lo strike sono esclusi.
  assert.match(evCatch, /if \(!pendingDraftConflict && \(isDuplicate \|\| isTopicGateAbort\) && selectedTopic\) \{[\s\S]*rememberConfirmedEvergreenDuplicate\(/u);
  assert.match(evCatch, /\} else if \(isQualityReject && qualityRejectCountsAsStrike\(e\) && selectedTopic\) \{/u);
  assert.equal(CREATE_ARTICLE.split('err.pendingDraftConflict = conflict;').length - 1, 1);
});

test('le bozze tolte a budget esaurito restano riservate per la scansione dello stesso run', () => {
  assert.match(RESUME_BLOCK, /const removedDrafts = exhaustedDrafts\.slice\(\);/u);
  assert.match(RESUME_BLOCK, /_pendingDraftsReservedForScan = \[\.\.\.stillPending, \.\.\.removedDrafts\];/u);
  // Anche la bozza portata a 3/3 dalla ripresa di questo run (la toglie rejectIncompleteTranslation).
  assert.match(RESUME_BLOCK, /if \(resumedDraft && !stillPending\.some\(\(draft\) => draft\.articleId === resumedDraft\.articleId\)\) \{\s+removedDrafts\.push\(resumedDraft\);/u);
  assert.match(RESUME_BLOCK, /if \(resume\.published\) return;\s+resumedDraft = claimedDraft;/u);
  // La somiglianza e quella con soglia minima di token, non la headlineSimilarity generica.
  assert.doesNotMatch(CREATE_ARTICLE, /similarity: headlineSimilarity, normalizeUrl: normalizeNewsUrl/u);
});

// ── una sola somiglianza dei titoli, anche per Google News e Trends ────────

function cutFunction(name) {
  const anchor = `function ${name}(`;
  const start = CREATE_ARTICLE.indexOf(anchor);
  assert.notEqual(start, -1, `${anchor} mancante in create-article.mjs`);
  const end = CREATE_ARTICLE.indexOf('\n}\n', start);
  assert.ok(end > start);
  return CREATE_ARTICLE.slice(start, end + 2);
}

// Le funzioni vere di create-article.mjs, ritagliate dal sorgente: il file non e importabile.
const resolveGoogleNewsHeadline = new Function(
  'sharedHeadlineSimilarity',
  'knownSourceValuesFor',
  'configuredNewsSourceNames',
  `${cutFunction('isGoogleNewsRssUrl')}\n${cutFunction('headlineSimilarity')}\n${cutFunction('resolveGoogleNewsHeadline')}\nreturn resolveGoogleNewsHeadline;`,
)(pending.headlineSimilarity, pending.knownSourceValuesFor, () => ['https://www.corrieredelticino.ch/rss']);

const GOOGLE_WRAPPER = 'https://news.google.com/rss/articles/CBMiabc';

test('Google News: un titolo breve contenuto in uno lungo non prende l\'URL di un\'altra notizia', () => {
  const candidate = { headline: 'Lugano', url: GOOGLE_WRAPPER, relatedHeadlines: [] };
  const directScan = [
    { headline: 'Lugano, ospedale: nuovo reparto di cardiologia', url: 'https://altra-notizia.ch/reparto', source: 'altra' },
  ];
  // Prima (containment incondizionata) il punteggio era 1,0 e l'URL veniva sostituito.
  const resolved = resolveGoogleNewsHeadline(candidate, directScan);
  assert.equal(resolved.url, GOOGLE_WRAPPER, 'l\'URL Google News non va sostituito con la pagina di un\'altra notizia');
  assert.equal(resolved._needsGoogleNewsDecode, true);
  assert.equal(resolved._resolvedFromGoogleNewsRss, undefined);
});

test('Google News: la stessa notizia con titolo breve ma abbastanza token distintivi si risolve ancora', () => {
  const long = 'Salario minimo a Ginevra: nuovi importi dal primo gennaio per i lavoratori';
  const candidate = { headline: 'Salario minimo Ginevra nuovi importi', url: GOOGLE_WRAPPER, relatedHeadlines: [] };
  const resolved = resolveGoogleNewsHeadline(candidate, [{ headline: long, url: 'https://rsi.ch/salario', source: 'rsi' }]);
  assert.equal(resolved.url, 'https://rsi.ch/salario');
  assert.ok(resolved._resolvedGoogleNewsScore >= 0.72);
});

test('i segnali Trends, brevi per natura, mantengono la containment incondizionata', () => {
  const signal = 'Lugano';
  const evidence = 'Lugano, ospedale: nuovo reparto di cardiologia';
  assert.equal(pending.headlineSimilarity(signal, evidence, { minContainmentTokens: 0 }), 1);
  assert.ok(pending.headlineSimilarity(signal, evidence) < 0.72);
  assert.match(CREATE_ARTICLE, /function trendSignalSimilarity\(signal, evidence, options = \{\}\) \{\s+return sharedHeadlineSimilarity\(signal, evidence, \{\s+minContainmentTokens: 0,\s+sources: \[\s+\.\.\.\(Array\.isArray\(options\?\.sources\) \? options\.sources : \[\]\),\s+\.\.\.configuredNewsSourceNames\(\),/u);
  assert.match(CREATE_ARTICLE, /attachTrendEvidenceToCandidates\(candidates, trendSignalSimilarity\)/u);
  // Unica implementazione: create-article non ricalcola piu Jaccard e containment per i titoli.
  assert.match(CREATE_ARTICLE, /function headlineSimilarity\(a, b, options\) \{\s+return sharedHeadlineSimilarity\(a, b, options\);/u);
  assert.doesNotMatch(CREATE_ARTICLE, /function stripNewsSourceSuffix\(/u);
});

const TITLE = 'Salario minimo a Ginevra: nuovi importi dal primo gennaio';

test('una testata nota dopo trattino, en dash, em dash o barra verticale si toglie, ovunque sia dichiarata', () => {
  const sources = ['Corriere del Ticino', 'https://www.rsi.ch/news', 'laRegione'];
  for (const suffix of ['- Corriere del Ticino', '– Corriere del Ticino', '— Corriere del Ticino', '| Corriere del Ticino', '– RSI Notizie', '| rsi', '- laRegione']) {
    assert.equal(pending.stripNewsSourceSuffix(`${TITLE} ${suffix}`, sources), TITLE, suffix);
  }
  // Il nome noto puo arrivare dall'host del feed, dal campo publisher o dalle fonti configurate.
  assert.equal(pending.stripNewsSourceSuffix(`${TITLE} – Corriere del Ticino`, ['corrieredelticino.ch']), TITLE);
  assert.equal(pending.stripNewsSourceSuffix(`${TITLE} | RSI`, ['https://www.rsi.ch/rss']), TITLE);
  // Due titoli con testate diverse e lo stesso testo hanno somiglianza 1.
  assert.equal(
    pending.headlineSimilarity(`${TITLE} – Corriere del Ticino`, `${TITLE} | RSI`, { sources: ['Corriere del Ticino', 'rsi.ch'] }),
    1,
  );
});

test('un sottotitolo dopo un trattino lungo non e una testata e il titolo resta intero', () => {
  const sources = ['Corriere del Ticino', 'rsi.ch'];
  for (const title of [
    'Cantiere Cornavin – lavori fino al 2031',
    'Ospedale di Lugano — nuovo reparto di cardiologia',
    'Salario minimo | nuovi importi a Ginevra',
    'Cantiere Cornavin - lavori fino al 2031',
  ]) {
    assert.equal(pending.stripNewsSourceSuffix(title, sources), title, title);
    // Senza testate note non si toglie mai niente.
    assert.equal(pending.stripNewsSourceSuffix(title), title);
  }
  // Un trattino senza spazi dentro il titolo non e un suffisso.
  assert.equal(pending.stripNewsSourceSuffix('Ex-dipendenti: nuove regole', sources), 'Ex-dipendenti: nuove regole');
  // Rilievo 1 (01:41Z): solo il nome COMPLETO o un alias esplicito; un'altra rubrica o notizia non e' un alias.
  for (const other of ['RSI A2', 'RSI Sport Ticino', 'RSI Lugano', 'rsi.ch/a2', 'RSIA2']) {
    assert.equal(pending.stripNewsSourceSuffix(`${TITLE} — ${other}`, ['rsi.ch']), `${TITLE} — ${other}`, other);
  }
  // Un segmento che solo contiene il nome noto in mezzo a un sottotitolo lungo non lo e.
  assert.equal(
    pending.stripNewsSourceSuffix('Il caso – la RSI racconta come cambia il lavoro frontaliero', ['rsi.ch']),
    'Il caso – la RSI racconta come cambia il lavoro frontaliero',
  );
});

test('due titoli con lo stesso prefisso e sottotitoli diversi non hanno somiglianza 1', () => {
  const a = 'Ospedale di Lugano – nuovo reparto di cardiologia aperto ai pazienti';
  const b = 'Ospedale di Lugano – sciopero degli infermieri dal primo marzo';
  const options = { sources: ['Corriere del Ticino', 'rsi.ch', 'laregione.ch'] };
  assert.ok(pending.headlineSimilarity(a, b, options) < 0.5, 'il prefisso comune non basta');
  assert.ok(pending.headlineSimilarity(a, b, { ...options, minContainmentTokens: 0 }) < 0.72);
  // E con Google News: l'URL non passa alla pagina dell'altra notizia.
  const resolved = resolveGoogleNewsHeadline(
    { headline: a, url: GOOGLE_WRAPPER, relatedHeadlines: [] },
    [{ headline: b, url: 'https://altra-notizia.ch/sciopero', source: 'altra' }],
  );
  assert.equal(resolved.url, GOOGLE_WRAPPER);
  assert.equal(resolved._needsGoogleNewsDecode, true);
});

test('Google News: la testata dichiarata dal feed si toglie e la stessa notizia si risolve ancora', () => {
  const resolved = resolveGoogleNewsHeadline(
    { headline: `${TITLE} – Corriere del Ticino`, url: GOOGLE_WRAPPER, relatedHeadlines: [], _publisherHost: 'corrieredelticino.ch' },
    [{ headline: `${TITLE} | RSI`, url: 'https://www.rsi.ch/salario', source: 'rsi.ch' }],
  );
  assert.equal(resolved.url, 'https://www.rsi.ch/salario');
  assert.equal(resolved._resolvedGoogleNewsScore, 1);
});

test('bozza in attesa: lo stesso titolo con la testata della bozza si riconosce, un sottotitolo diverso no', () => {
  const drafts = [{
    articleId: 'salario',
    sourceUrl: 'https://www.corrieredelticino.ch/a/1',
    sourceTitle: `${TITLE} – Corriere del Ticino`,
    sourceContext: {},
    data: { content: { it: { title: 'Titolo IT senza relazione alcuna' } } },
  }];
  const same = pending.findPendingDraftConflict(drafts, { sourceUrl: 'https://altro.ch/2', headline: `${TITLE} | RSI`, sources: ['rsi.ch'] });
  assert.equal(same?.reason, 'similar-headline');
  const subtitle = pending.findPendingDraftConflict(
    [{ ...drafts[0], sourceTitle: 'Ospedale di Lugano – nuovo reparto di cardiologia aperto ai pazienti' }],
    { sourceUrl: 'https://altro.ch/3', headline: 'Ospedale di Lugano – sciopero degli infermieri dal primo marzo', sources: ['rsi.ch'] },
  );
  assert.equal(subtitle, null);
});

test('catena delle cause: copre gli errors di un AggregateError e resta limitata', () => {
  const agg = new AggregateError([exhausted(), new Error('x')], 'aggregato');
  const chain = pending.errorCauseChain(incomplete(agg));
  assert.ok(chain.includes(agg) && chain.some((entry) => entry.code === 'ALL_MODELS_EXHAUSTED'));
  assert.equal(pending.classifyPendingResumeEnd(incomplete(agg), {}).resume, false);
  // Come il walker di ai-models.mjs: profondita' 0-4.
  let deep = new Error('0');
  for (let i = 1; i < 20; i += 1) deep = new Error(String(i), { cause: deep });
  assert.equal(pending.errorCauseChain(deep).length, 5);
});

test('la catena reale di una traduzione incompleta e di due anelli: bastano 5 livelli', () => {
  // rejectIncompleteTranslation avvolge l'errore di translateArticle, che porta pendingBodyTranslations
  // (assertNoPendingBodyTranslations in free-mt-recovery.mjs, senza cause): due anelli.
  const FREE_MT_RECOVERY = fs.readFileSync(path.join(ROOT, 'generator/scripts/lib/free-mt-recovery.mjs'), 'utf8');
  const assertBody = FREE_MT_RECOVERY.slice(FREE_MT_RECOVERY.indexOf('export function assertNoPendingBodyTranslations'));
  assert.doesNotMatch(assertBody.slice(0, assertBody.indexOf('\n}\n')), /cause/u);
  assert.match(CREATE_ARTICLE, /if \(missingFields\.length > 0 && translationError\?\.pendingBodyTranslations\) \{\s+rejectIncompleteTranslation\(missingFields, translationError\);/u);
  assert.equal(pending.errorCauseChain(incomplete(new Error('pendenti'))).length, 2);
});

// ── esaurimento dei provider assorbito dal recupero per campo ──────────────

test('il tracker conta solo gli esaurimenti veri, non il tetto di tempo ne gli errori qualunque', () => {
  const isQuotaExhausted = (entry) => /daily quota/iu.test(String(entry?.message || ''));
  const tracker = pending.createProviderExhaustionTracker({ isQuotaExhausted });
  assert.deepEqual(tracker.snapshot(), { count: 0, sites: [] });
  assert.equal(tracker.note(new Error('numeric-association'), 'missing-field-retry'), false);
  assert.equal(tracker.note(exhausted({ deadlineBeforeCascade: true }), 'missing-field-retry'), false, 'scadenza prima della cascata: tetto di tempo');
  assert.equal(tracker.note(null), false);
  assert.equal(tracker.note(exhausted(), 'missing-field-retry'), true);
  assert.equal(tracker.note(exhausted(), 'missing-field-retry'), true);
  assert.equal(tracker.note(new Error('Daily quota exceeded'), 'pending-body-lane'), true);
  assert.deepEqual(tracker.snapshot(), { count: 3, sites: ['missing-field-retry', 'pending-body-lane'] });
  tracker.reset();
  assert.deepEqual(tracker.snapshot(), { count: 0, sites: [] });
});

test('traduzione incompleta senza causa ma con esaurimento assorbito per campo: si rilancia, non si scansiona', () => {
  // La forma reale: errore di rejectIncompleteTranslation senza provider nella catena (assertNoPendingBodyTranslations
  // conserva solo i marker), con il segnale raccolto durante il recupero per campo.
  const error = incomplete(new Error('Traduzioni body pendenti: en.body1'));
  assert.deepEqual(pending.classifyPendingResumeEnd(error, {}), { resume: true, reason: 'translation-incomplete' }, 'senza segnale si prosegue');
  error.providerExhaustion = { count: 2, sites: ['missing-field-retry'] };
  assert.deepEqual(pending.classifyPendingResumeEnd(error, {}), { resume: false, reason: 'provider-exhausted' });
  // Un segnale a zero non blocca.
  error.providerExhaustion = { count: 0, sites: [] };
  assert.equal(pending.classifyPendingResumeEnd(error, {}).resume, true);
});

test('create-article raccoglie l\'esaurimento in ogni punto che assorbe errori di traduzione e lo allega all\'errore', () => {
  assert.match(CREATE_ARTICLE, /const _translationProviderExhaustion = createProviderExhaustionTracker\(\{ isQuotaExhausted: isQuotaExhaustedError \}\);/u);
  // Reset a ogni traduzione, prima di qualunque lavoro.
  const start = CREATE_ARTICLE.indexOf('async function translateArticle(data) {');
  assert.ok(CREATE_ARTICLE.indexOf('_translationProviderExhaustion.reset();', start) > start);
  assert.ok(CREATE_ARTICLE.indexOf('_translationProviderExhaustion.reset();', start) < CREATE_ARTICLE.indexOf('resetBodyTranslationPending(data);', start) + 1);
  // Ogni chiamata dei provider della traduzione passa da callWithRetry: l'esaurimento si registra li',
  // PRIMA che i catch del recupero per campo lo assorbano. I blocchi del loop sono ritagliati verbatim dai
  // test (translate-article-truncation-fallback) con un elenco fisso di identificatori iniettati, quindi
  // non vi si aggiungono riferimenti al tracker.
  assert.match(CREATE_ARTICLE, /try \{\s+raw = await call\(tokens, retry === 2 \? 0\.3 : 0\.5\);\s+\} catch \(callError\) \{[\s\S]*?_translationProviderExhaustion\.note\(callError, 'callWithRetry'\);\s+throw callError;/u);
  for (const catchSite of ["'missing-field-retry'", "'truncation-retry'", "'translation-check-retry'", "'locale-batch'"]) {
    assert.ok(!CREATE_ARTICLE.includes(`_translationProviderExhaustion.note(`) || !CREATE_ARTICLE.includes(`, ${catchSite})`), `${catchSite}: il catch ritagliato dai test non deve citare il tracker`);
  }
  assert.match(CREATE_ARTICLE, /Promise\.resolve\(attempt\)\.catch\(\(laneError\) => \{[\s\S]*?_translationProviderExhaustion\.note\(laneError, 'pending-body-lane'\);\s+throw laneError;/u);
  // Allegato all'errore di traduzione incompleta, letto da classifyPendingResumeEnd.
  assert.match(CREATE_ARTICLE, /error\.providerExhaustion = _translationProviderExhaustion\.snapshot\(\);/u);
});

test('l\'aggancio non tocca la sezione identica di free-translate: il segnale vive in create-article e nel modulo corpus-only', () => {
  const section = FREE_TRANSLATE.slice(
    FREE_TRANSLATE.indexOf('// ── Codex Luna Max (decisione del proprietario'),
    FREE_TRANSLATE.indexOf('// ── Google Cloud Translation'),
  );
  assert.doesNotMatch(section, /providerExhaustion|createProviderExhaustionTracker/u);
});
