#!/usr/bin/env node

/**
 * Transazione bounded per recycle-stale-prs.yml.
 *
 * Il marker e' un handoff non-triggerante: il consumer e' questo stesso
 * workflow, mentre solo `agent:fix` avvia issue-fix. Ogni mutazione che puo'
 * chiudere una PR o cancellare un ref usa il token PAT/App gia' provato con
 * una scrittura sulla issue. Le letture ambigue lasciano il marker pending.
 */
import { spawnSync } from 'node:child_process';

const env = process.env;
const REPO = env.REPO || '';
const PAT = env.PAT || env.APP_TOKEN || env.GITHUB_PAT_NANAKO || env.GITHUB_PAT || '';
const DRY_RUN = (env.DRY_RUN || 'true') === 'true';
const PENDING_LABEL = 'recycle:pending';
const PENDING_DESCRIPTION = 'Recycle transaction pending; do not trigger issue-fix.';
const MARKER_PREFIX = '<!-- recycle-stale-prs:pending:v1 ';
const MARKER_SUFFIX = ' -->';
const SHA_RE = /^[0-9a-f]{40}$/i;
const TRUSTED_LOGINS = new Set([
  'frontaliere-automation[bot]',
  'nanakokyobashi-rgb',
  'valerielinc-ops',
]);

function log(message) {
  process.stdout.write(`${message}\n`);
}

function gh(args, token = PAT) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    env: token ? { ...env, GH_TOKEN: token } : env,
  });
  return {
    ok: result.status === 0,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    status: result.status,
  };
}

function json(value, context) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${context}: JSON non valido`);
  }
}

function jsonLines(value, context) {
  const lines = String(value).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.map((line) => json(line, context));
}

function labelsOf(value, context) {
  if (!Array.isArray(value)) throw new Error(`${context}: labels non e' un array`);
  return value.map((label, index) => {
    if (!label || typeof label !== 'object' || typeof label.name !== 'string' || label.name.length === 0) {
      throw new Error(`${context}: label[${index}] non verificabile`);
    }
    return label.name;
  });
}

function commentsOf(value, context) {
  if (!Array.isArray(value)) throw new Error(`${context}: comments non e' un array`);
  return value.map((comment, index) => {
    if (!comment || typeof comment !== 'object' || typeof comment.body !== 'string'
      || !comment.author || typeof comment.author !== 'object'
      || typeof comment.author.login !== 'string') {
      throw new Error(`${context}: comment[${index}] non verificabile`);
    }
    return { body: comment.body, author: comment.author.login };
  });
}

function issueSnapshot(issue, token = PAT) {
  const result = gh([
    'issue', 'view', String(issue), '--repo', REPO,
    '--json', 'state,labels,comments',
  ], token);
  if (!result.ok) throw new Error(`issue #${issue}: snapshot non leggibile`);
  const value = json(result.stdout, `issue #${issue}`);
  if (!value || typeof value !== 'object' || typeof value.state !== 'string') {
    throw new Error(`issue #${issue}: snapshot non verificabile`);
  }
  return {
    state: value.state,
    labels: labelsOf(value.labels, `issue #${issue}`),
    comments: commentsOf(value.comments, `issue #${issue}`),
  };
}

function markerFromComment(comment) {
  if (!TRUSTED_LOGINS.has(comment.author) || !comment.body.startsWith(MARKER_PREFIX)
    || !comment.body.endsWith(MARKER_SUFFIX)) return null;
  const encoded = comment.body.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length);
  try {
    const record = JSON.parse(encoded);
    if (!record || typeof record !== 'object') return null;
    return record;
  } catch {
    return null;
  }
}

function validRecord(record, issue, expected = {}) {
  if (record?.version !== 1 || record.kind !== 'recycle-stale-pr'
    || !Number.isSafeInteger(record.pr) || record.pr < 1
    || record.repo !== REPO || !Number.isSafeInteger(record.sourceIssue) || record.sourceIssue < 1
    || record.sourceIssue !== issue
    || typeof record.ref !== 'string' || record.ref.length === 0
    || typeof record.sha !== 'string' || !SHA_RE.test(record.sha)
    || !Number.isInteger(record.attempt) || record.attempt < 1 || record.attempt > 100
    || record.phase !== 'prepared' || typeof record.preparedAt !== 'string'
    || !Number.isFinite(Date.parse(record.preparedAt))) return false;
  if (expected.pr !== undefined && record.pr !== expected.pr) return false;
  if (expected.ref !== undefined && record.ref !== expected.ref) return false;
  if (expected.sha !== undefined && record.sha.toLowerCase() !== expected.sha.toLowerCase()) return false;
  return true;
}

function recordsForIssue(snapshot, issue, expected = {}) {
  const records = snapshot.comments.map(markerFromComment)
    .filter((record) => record && validRecord(record, issue, expected));
  if (records.length > 1) throw new Error(`issue #${issue}: marker pending duplicati`);
  return records[0] || null;
}

function hasLabel(snapshot, name) {
  return snapshot.labels.includes(name);
}

function markerBody(record) {
  return `${MARKER_PREFIX}${JSON.stringify(record)}${MARKER_SUFFIX}`;
}

function closeMarker(record) {
  return `<!-- recycle-stale-prs:close:v1 ${JSON.stringify({
    version: 1,
    kind: 'recycle-stale-pr',
    pr: record.pr,
    repo: record.repo,
    ref: record.ref,
    sha: record.sha,
    sourceIssue: record.sourceIssue,
    preparedAt: record.preparedAt,
  })} -->`;
}

function listLines(url, jq, context) {
  const result = gh(['api', '--paginate', url, '--jq', jq]);
  if (!result.ok) throw new Error(`${context}: query paginata fallita`);
  return jsonLines(result.stdout, context);
}

function validatePendingEntry(entry, context) {
  if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.number) || entry.number < 1) {
    throw new Error(`${context}: numero issue non verificabile`);
  }
  labelsOf(entry.labels, context);
  return entry;
}

function validateStaleEntry(entry, context) {
  if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.number) || entry.number < 1
    || typeof entry.title !== 'string' || typeof entry.createdAt !== 'string'
    || typeof entry.headRefName !== 'string') throw new Error(`${context}: PR non verificabile`);
  labelsOf(entry.labels, context);
  return entry;
}

function fetchPendingList() {
  const entries = listLines(
    `repos/${REPO}/issues?state=all&labels=${encodeURIComponent(PENDING_LABEL)}&per_page=100`,
    '.[] | {number, labels}',
    'lista recycle:pending',
  );
  return entries.map((entry, index) => validatePendingEntry(entry, `lista pending[${index}]`));
}

function fetchStaleList() {
  const entries = listLines(
    `repos/${REPO}/pulls?state=open&per_page=100`,
    '.[] | {number, title, body, createdAt: .created_at, headRefName: (.head.ref // ""), labels: (.labels // null)}',
    'lista stale-review',
  );
  return entries.map((entry, index) => validateStaleEntry(entry, `lista stale[${index}]`));
}

function fetchPr(number, token = PAT) {
  const result = gh([
    'pr', 'view', String(number), '--repo', REPO,
    '--json', 'state,commits,headRepository,headRepositoryOwner,headRefName,headRefOid,closedBy,closedAt,comments',
  ], token);
  if (!result.ok) throw new Error(`PR #${number}: metadata non leggibile`);
  const value = json(result.stdout, `PR #${number}`);
  if (!value || typeof value !== 'object' || typeof value.state !== 'string'
    || !Array.isArray(value.commits) || !value.headRepository
    || typeof value.headRefName !== 'string' || !SHA_RE.test(String(value.headRefOid || ''))) {
    throw new Error(`PR #${number}: metadata non verificabile`);
  }
  const repo = typeof value.headRepository.nameWithOwner === 'string'
    ? value.headRepository.nameWithOwner
    : (value.headRepository.owner?.login && value.headRepository.name
      ? `${value.headRepository.owner.login}/${value.headRepository.name}` : '');
  if (!repo) throw new Error(`PR #${number}: head repository non verificabile`);
  const prComments = commentsOf(value.comments, `PR #${number}`);
  return {
    ...value,
    headRepo: repo,
    headSha: String(value.headRefOid),
    lastCommit: value.commits
      .map((commit) => commit && typeof commit.committedDate === 'string' ? commit.committedDate : '')
      .filter(Boolean)
      .sort()
      .at(-1) || '',
    prComments,
  };
}

function metadataMatches(record, meta) {
  return meta.headRepo === record.repo
    && meta.headRefName === record.ref
    && meta.headSha.toLowerCase() === record.sha.toLowerCase();
}

function trustedClosure(meta, record) {
  const login = meta.closedBy && typeof meta.closedBy.login === 'string' ? meta.closedBy.login : '';
  const closedAt = typeof meta.closedAt === 'string' ? Date.parse(meta.closedAt) : NaN;
  const prepared = Date.parse(record.preparedAt);
  const closeComment = closeMarker(record);
  return meta.state === 'CLOSED' && TRUSTED_LOGINS.has(login)
    && Number.isFinite(closedAt) && Number.isFinite(prepared) && closedAt >= prepared
    && meta.prComments.some((comment) => TRUSTED_LOGINS.has(comment.author) && comment.body === closeComment);
}

function parseStatus(raw) {
  const first = String(raw).replace(/\r/g, '').split('\n').find((line) => line.startsWith('HTTP/')) || '';
  const match = /^HTTP\/[^ ]+\s+(\d{3})/.exec(first);
  return match ? Number(match[1]) : null;
}

function responseBody(raw) {
  const normalized = String(raw).replace(/\r/g, '');
  const index = normalized.indexOf('\n\n');
  return index >= 0 ? normalized.slice(index + 2) : normalized;
}

function sleepTwoSeconds() {
  const result = spawnSync('sleep', ['2'], { encoding: 'utf8', env });
  return result.status === 0;
}

function refProbe(record) {
  const result = gh(['api', '--include', `repos/${REPO}/git/refs/heads/${record.ref}`]);
  const status = parseStatus(result.stdout);
  if (status === 404) return { state: 'absent' };
  if (!result.ok || status !== 200) return { state: 'unknown' };
  let body;
  try { body = json(responseBody(result.stdout), `ref ${record.ref}`); } catch { return { state: 'unknown' }; }
  const sha = body?.object?.sha;
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return { state: 'unknown' };
  if (sha.toLowerCase() !== record.sha.toLowerCase()) return { state: 'changed', sha };
  return { state: 'present', sha };
}

function refIsShared(record) {
  let entries;
  try {
    entries = listLines(
      `repos/${REPO}/pulls?state=all&per_page=100`,
      '.[] | {number, headRepo: (.head.repo.full_name // ""), headRef: (.head.ref // "")}',
      'lista PR per guard ref condiviso',
    );
  } catch (error) {
    log(`PR #${record.pr}: lista ref condivisi non verificabile — preservo il ref`);
    return null;
  }
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.number)
      || typeof entry.headRepo !== 'string' || entry.headRepo.length === 0
      || typeof entry.headRef !== 'string' || entry.headRef.length === 0) {
      log(`PR #${record.pr}: schema lista ref condivisi[${index}] non verificabile`);
      return null;
    }
    if (entry.number !== record.pr && entry.headRepo === REPO && entry.headRef === record.ref) return true;
  }
  return false;
}

function releaseRef(record, deadline) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (Date.now() / 1000 >= deadline) return false;
    const probe = refProbe(record);
    if (probe.state === 'absent') return true;
    if (probe.state === 'changed' || probe.state === 'unknown') return false;
    const shared = refIsShared(record);
    if (shared !== false) return false;
    if (Date.now() / 1000 >= deadline) return false;
    const deleted = gh(['api', '-X', 'DELETE', `repos/${REPO}/git/refs/heads/${record.ref}`]);
    if (!deleted.ok) return false;
    const after = refProbe(record);
    if (after.state === 'absent') return true;
    if (after.state === 'changed' || after.state === 'unknown') return false;
    if (attempt < 3 && Date.now() / 1000 < deadline && !sleepTwoSeconds()) return false;
  }
  return false;
}

function issueHasPending(snapshot) {
  return hasLabel(snapshot, PENDING_LABEL);
}

function exactPendingSnapshot(issue, snapshot, record) {
  if (snapshot.state !== 'OPEN' || !issueHasPending(snapshot)) return false;
  try {
    const found = recordsForIssue(snapshot, issue, {
      pr: record.pr,
      ref: record.ref,
      sha: record.sha,
    });
    return Boolean(found && found.sourceIssue === issue && found.repo === REPO);
  } catch {
    return false;
  }
}

function removePendingLabel(issue, requireAgentFix = true, deadline = Number.POSITIVE_INFINITY) {
  let snapshot;
  try { snapshot = issueSnapshot(issue); } catch { return false; }
  if (snapshot.state !== 'OPEN' || (requireAgentFix && !hasLabel(snapshot, 'agent:fix'))) return false;
  if (Date.now() / 1000 >= deadline) return false;
  const edit = gh(['issue', 'edit', String(issue), '--repo', REPO, '--remove-label', PENDING_LABEL]);
  if (!edit.ok) return false;
  try {
    snapshot = issueSnapshot(issue);
  } catch { return false; }
  return snapshot.state === 'OPEN' && !hasLabel(snapshot, PENDING_LABEL)
    && (!requireAgentFix || hasLabel(snapshot, 'agent:fix'));
}

function handoff(issue, record, deadline) {
  let snapshot;
  try { snapshot = issueSnapshot(issue); } catch { return false; }
  if (!exactPendingSnapshot(issue, snapshot, record)) return false;
  // Una fotografia positiva dimostra che un precedente run ha gia' consegnato
  // il trigger: non ripetere remove/add e non rischiare un secondo fixer.
  if (hasLabel(snapshot, 'agent:fix')) return removePendingLabel(issue, true, deadline);

  if (Date.now() / 1000 >= deadline) return false;
  const remove = gh(['issue', 'edit', String(issue), '--repo', REPO, '--remove-label', 'agent:fix']);
  if (!remove.ok) return false;
  try { snapshot = issueSnapshot(issue); } catch { return false; }
  if (!exactPendingSnapshot(issue, snapshot, record) || hasLabel(snapshot, 'agent:fix')) return false;
  if (Date.now() / 1000 >= deadline) return false;
  const add = gh(['issue', 'edit', String(issue), '--repo', REPO, '--add-label', 'agent:fix']);
  if (!add.ok) return false;
  try { snapshot = issueSnapshot(issue); } catch { return false; }
  if (!exactPendingSnapshot(issue, snapshot, record) || !hasLabel(snapshot, 'agent:fix')) return false;
  return removePendingLabel(issue, true, deadline);
}

function closeWithToken(record, issue, deadline) {
  if (Date.now() / 1000 >= deadline) return null;
  const comment = closeMarker(record);
  const result = gh(['pr', 'close', String(record.pr), '--repo', REPO, '--comment', comment]);
  if (!result.ok) return null;
  if (Date.now() / 1000 >= deadline) return null;
  try {
    const meta = fetchPr(record.pr);
    return trustedClosure(meta, record) ? meta : null;
  } catch {
    return null;
  }
}

function preparePending(issue, record, snapshot, deadline) {
  let marker;
  try { marker = recordsForIssue(snapshot, issue); } catch { return null; }
  if (marker && !validRecord(marker, issue, { pr: record.pr, ref: record.ref, sha: record.sha })) return null;
  if (!marker) {
    if (Date.now() / 1000 >= deadline) return null;
    const comment = gh(['issue', 'comment', String(issue), '--repo', REPO, '--body', markerBody(record)]);
    if (!comment.ok) return null;
    marker = record;
  }
  if (Date.now() / 1000 >= deadline) return null;
  const label = gh(['issue', 'edit', String(issue), '--repo', REPO, '--add-label', PENDING_LABEL]);
  if (!label.ok) return null;
  let readback;
  try { readback = issueSnapshot(issue); } catch { return null; }
  if (!exactPendingSnapshot(issue, readback, marker) || hasLabel(readback, 'agent:fix')) return null;
  return marker;
}

function parseMax(value) {
  if (!/^[1-9][0-9]*$/.test(value) || value.length > 3) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= 100 ? number : null;
}

function parseAge(value) {
  const number = Number(value);
  const seconds = number * 3600;
  return Number.isFinite(number) && Number.isFinite(seconds) && number >= 0 ? seconds : null;
}

function sourceIssue(title, body) {
  const match = /\(#([0-9]+)\)/.exec(title) || /closes #([0-9]+)/i.exec(body || '');
  if (!match) return null;
  const issue = Number(match[1]);
  return Number.isSafeInteger(issue) && issue > 0 ? issue : null;
}

function autonomous(entry) {
  const names = labelsOf(entry.labels, `PR #${entry.number}`);
  return names.includes('agent:autofix') || entry.headRefName.startsWith('fix/');
}

function currentIssueSnapshot(issue) {
  try { return issueSnapshot(issue); } catch { return null; }
}

function processPending(issue, budget, deadline) {
  if (budget.used >= budget.max || Date.now() / 1000 >= deadline) return false;
  if (DRY_RUN) {
    log(`(dry-run) pending issue #${issue}: nessuna recovery/mutazione`);
    return true;
  }
  let snapshot;
  try { snapshot = issueSnapshot(issue); } catch (error) {
    log(`pending issue #${issue}: snapshot non verificabile — nessuna mutazione`);
    return true;
  }
  if (snapshot.state !== 'OPEN' || !hasLabel(snapshot, PENDING_LABEL)) {
    log(`pending issue #${issue}: stato/label non eleggibile — nessuna mutazione`);
    return true;
  }
  let record;
  try { record = recordsForIssue(snapshot, issue); } catch {
    log(`pending issue #${issue}: marker ambiguo — nessuna mutazione`);
    return true;
  }
  if (!record) {
    log(`pending issue #${issue}: marker assente o non trusted — nessuna mutazione`);
    return true;
  }
  if (hasLabel(snapshot, 'agent:fix')) {
    budget.used += 1;
    if (removePendingLabel(issue, true, deadline)) log(`pending issue #${issue}: handoff gia' positivo, pending rimosso`);
    else log(`pending issue #${issue}: handoff positivo ma cleanup pending non verificato`);
    return true;
  }
  let meta;
  try { meta = fetchPr(record.pr); } catch {
    log(`pending issue #${issue}: PR #${record.pr} non verificabile — nessuna mutazione`);
    return true;
  }
  if (!metadataMatches(record, meta)) {
    log(`pending issue #${issue}: HEAD corrente diversa dal record — nessuna mutazione`);
    return true;
  }
  if (meta.state === 'MERGED' || (meta.state !== 'OPEN' && meta.state !== 'CLOSED')) {
    log(`pending issue #${issue}: stato PR ${meta.state} non autorizza mutazioni`);
    return true;
  }
  budget.used += 1;
  if (meta.state === 'OPEN') {
    meta = closeWithToken(record, issue, deadline);
    if (!meta) {
      log(`pending issue #${issue}: close/provenance non verificata — pending conservato`);
      return true;
    }
  } else if (!trustedClosure(meta, record)) {
    log(`pending issue #${issue}: chiusura senza provenance trusted — pending conservato`);
    return true;
  }
  const recheck = currentIssueSnapshot(issue);
  if (!recheck || !exactPendingSnapshot(issue, recheck, record) || hasLabel(recheck, 'agent:fix')) {
    log(`pending issue #${issue}: issue/marker cambiati dopo close — nessuna mutazione ulteriore`);
    return true;
  }
  if (!releaseRef(record, deadline)) {
    log(`pending issue #${issue}: ref non liberato/verificato — pending conservato`);
    return true;
  }
  if (handoff(issue, record, deadline)) log(`pending issue #${issue}: recovery convergente completata`);
  else log(`pending issue #${issue}: handoff non verificato — pending conservato`);
  return true;
}

function processNew(entry, maxAge, budget, deadline) {
  if (budget.used >= budget.max || Date.now() / 1000 >= deadline) return false;
  const names = labelsOf(entry.labels, `PR #${entry.number}`);
  if (!names.includes('stale-review') || names.includes('autorebase-reopen-failed') || !autonomous(entry)) return true;
  const created = Date.parse(entry.createdAt);
  if (!Number.isFinite(created) || (Date.now() - created) / 1000 < maxAge) return true;
  let meta;
  try { meta = fetchPr(entry.number); } catch { log(`PR #${entry.number}: metadata non verificabile — skip`); return true; }
  const lastCommit = Date.parse(meta.lastCommit || '');
  if (meta.state !== 'OPEN' || !Number.isFinite(lastCommit)
    || (Date.now() - lastCommit) / 1000 < maxAge) return true;
  if (meta.headRepo !== REPO || !meta.headRefName || !SHA_RE.test(meta.headSha)) return true;
  const issue = sourceIssue(entry.title, entry.body || '');
  if (!issue) return true;
  const snapshot = currentIssueSnapshot(issue);
  if (!snapshot || snapshot.state !== 'OPEN' || hasLabel(snapshot, 'agent:fix')) return true;
  if (hasLabel(snapshot, PENDING_LABEL)) return true;
  const record = {
    version: 1,
    kind: 'recycle-stale-pr',
    pr: entry.number,
    repo: REPO,
    ref: meta.headRefName,
    sha: meta.headSha,
    sourceIssue: issue,
    attempt: budget.used + 1,
    phase: 'prepared',
    preparedAt: new Date().toISOString(),
  };
  if (!validRecord(record, issue, { pr: entry.number, ref: meta.headRefName, sha: meta.headSha })) return true;
  if (DRY_RUN) { log(`(dry-run) PR #${entry.number} eleggibile, nessuna mutazione`); return true; }
  budget.used += 1;
  const marker = preparePending(issue, record, snapshot, deadline);
  if (!marker) { log(`PR #${entry.number}: pending record non verificato — nessuna close`); return true; }
  let current;
  try { current = fetchPr(entry.number); } catch { return true; }
  if (!metadataMatches(marker, current)) { log(`PR #${entry.number}: HEAD cambiata dopo pending — pending conservato`); return true; }
  if (current.state === 'OPEN') current = closeWithToken(marker, issue, deadline);
  if (!current || !trustedClosure(current, marker)) {
    log(`PR #${entry.number}: close/provenance non verificata — pending conservato`);
    return true;
  }
  const recheck = currentIssueSnapshot(issue);
  if (!recheck || !exactPendingSnapshot(issue, recheck, marker) || hasLabel(recheck, 'agent:fix')) return true;
  if (!releaseRef(marker, deadline)) { log(`PR #${entry.number}: ref non liberato/verificato — pending conservato`); return true; }
  if (handoff(issue, marker, deadline)) log(`issue #${issue} ri-accodata (agent:fix via token handoff)`);
  else log(`PR #${entry.number}: handoff non verificato — pending conservato`);
  return true;
}

function main() {
  if (!REPO) { log('::error::REPO mancante'); process.exitCode = 1; return; }
  if (!PAT) { log('Nessun token operativo runtime: recycle inerte.'); return; }
  const max = parseMax(env.MAX_RECYCLES_PER_RUN || '5');
  const maxAge = parseAge(env.MAX_AGE_HOURS || '24');
  if (max === null) { log(`::error::MAX_RECYCLES_PER_RUN non rappresentabile (ricevuto: ${env.MAX_RECYCLES_PER_RUN || ''})`); process.exitCode = 1; return; }
  if (maxAge === null) { log(`::error::MAX_AGE_HOURS non rappresentabile (ricevuto: ${env.MAX_AGE_HOURS || ''})`); process.exitCode = 1; return; }
  const now = Math.floor(Date.now() / 1000);
  const requestedBudget = Number(env.RUN_BUDGET_SECONDS || 540);
  const budgetSeconds = Number.isFinite(requestedBudget) && requestedBudget >= 0
    ? Math.min(requestedBudget, 540) : 540;
  const deadline = Number.isFinite(Number(env.RECYCLE_DEADLINE_EPOCH))
    ? Number(env.RECYCLE_DEADLINE_EPOCH) : now + budgetSeconds;
  const budget = { used: 0, max };
  let pending;
  let stale;
  try {
    pending = fetchPendingList();
    stale = fetchStaleList();
  } catch (error) {
    log(`::error::Scan non verificabile: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  if (!DRY_RUN) {
    if (Date.now() / 1000 >= deadline) {
      log('Deadline recycle raggiunta prima delle mutazioni — nessuna azione.');
      return;
    }
    const label = gh(['label', 'create', PENDING_LABEL, '--description', PENDING_DESCRIPTION, '--color', '5319e7', '--force']);
    if (!label.ok) { log('::error::label recycle:pending non creabile/verificabile — nessuna mutazione'); process.exitCode = 1; return; }
  }
  log(`pending: ${pending.length}; stale-review PR: ${stale.length}; budget: ${max}`);
  for (const entry of pending) {
    if (budget.used >= budget.max || Date.now() / 1000 >= deadline) break;
    processPending(entry.number, budget, deadline);
  }
  for (const entry of stale) {
    if (budget.used >= budget.max || Date.now() / 1000 >= deadline) break;
    processNew(entry, maxAge, budget, deadline);
  }
  log(`Recycle scan completo (azioni riservate: ${budget.used}/${budget.max}).`);
}

main();
