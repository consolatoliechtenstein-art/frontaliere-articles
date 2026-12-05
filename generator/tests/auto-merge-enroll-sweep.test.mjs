/**
 * Regressioni per l'enrollment periodico dell'auto-merge nativo.
 * Il workflow non va eseguito dai test: la policy pura usata dal workflow
 * valida la scansione senza trasformare una pagina persa o una risposta API
 * fallita in una coda vuota, e mantiene il filtro base/head esplicito.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { enrollablePullRequestNumbers } from '../../scripts/ci/native-automerge-sweep-policy.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WORKFLOW = path.join(ROOT, '.github/workflows/auto-merge-enroll-sweep.yml');
const NATIVE_WORKFLOW = path.join(ROOT, '.github/workflows/enable-native-automerge.yml');
const source = fs.readFileSync(WORKFLOW, 'utf8');
const nativeSource = fs.readFileSync(NATIVE_WORKFLOW, 'utf8');

function downloaderBlock(workflow) {
  const start = workflow.indexOf('download_and_check() {');
  const end = workflow.indexOf('\n          }', start);
  return start >= 0 && end > start ? workflow.slice(start, end) : '';
}

test('#1139: auto-merge sweep usa REST paginata e fallisce chiuso sulla lettura', () => {
  assert.match(source, /if ! gh api --paginate --slurp/);
  assert.match(source, /repos\/\$\{REPO\}\/pulls\?state=open&per_page=100/);
  assert.match(source, /pages_file=/);
  assert.match(source, /native-automerge-sweep-policy\.mjs/);
  assert.match(source, /--enroll "\$pages_file"/);
  assert.match(source, /'scripts\/ci\/native-automerge-gate\.mjs\|native-automerge-gate\.mjs'/);
  assert.match(source, /'scripts\/ci\/lib\/transport-pr\.mjs\|lib\/transport-pr\.mjs'/);
  assert.match(source, /source_path="\$\{spec%%\|\*\}"/);
  assert.match(source, /patToken = await readCorpusGitHubPat\(\)/);
  assert.match(source, /env: \{ \.\.\.env, GH_TOKEN: token, FALLBACK_GH_TOKEN: fallback \}/);
  assert.match(source, /if node "\$NATIVE_AUTOMERGE_HELPER_DIR\/native-automerge-gate\.mjs"/);
  assert.doesNotMatch(source, /gh pr merge/, 'lo sweep non deve avere un decisore di merge separato dal gate trusted');
  assert.match(source, /echo "::error::lettura paginata/);
  assert.match(source, /echo "::error::payload REST paginato/);
  assert.doesNotMatch(source, /^\s*prs=\$\(gh pr list/m);
  assert.doesNotMatch(source, /^\s*--limit 200/m);
  assert.doesNotMatch(source, /^\s*.*\|\| true/m);
  // Gli helper arrivano dal raw CDN sul REPO, non da `gh api` (quota REST) e
  // non dal checkout della PR. Il ref non e' piu' il branch `main` ma una SHA
  // pinnata: con `/main` ogni helper e' una lettura indipendente, e un
  // avanzamento di `main` fra due download comporrebbe revisioni miste.
  // L'asserzione guarda la FORMA (raw CDN + ref risolto), non la stringa
  // `/main`, che era il modo in cui il pin veniva scambiato per una
  // regressione.
  assert.match(source, /raw_base_url="https:\/\/raw\.githubusercontent\.com\/\$\{GITHUB_REPOSITORY\}\/\$\{policy_ref\}"/);
  assert.match(source, /git ls-remote "https:\/\/github\.com\/\$\{GITHUB_REPOSITORY\}" refs\/heads\/main/,
    'il ref pinnato deve essere risolto da git ls-remote, non dalla REST');
  assert.ok(!/gh api .*contents\//u.test(source),
    'gli helper non devono tornare a passare dalla quota REST');
  assert.doesNotMatch(source, /gh api "repos\/\$\{GITHUB_REPOSITORY\}\/contents/);
});

test('#1604: anche il fallback periodico ritenta il bootstrap senza aprire un percorso fail-open', () => {
  const downloader = downloaderBlock(source);
  assert.ok(downloader.length > 0, 'helper downloader block non trovato');
  assert.match(downloader, /for attempt in 1 2 3/);
  assert.match(downloader, /--output "\$destination"/);
  assert.match(downloader, /--write-out '%\{http_code\}'/);
  assert.match(downloader, /--connect-timeout 10 --max-time 60/);
  assert.match(downloader, /grep -Eq '\^2\[0-9\]\[0-9\]\$' "\$status_file"/);
  assert.match(downloader, /timeout/);
  assert.match(downloader, /deadline\[\[:space:\]\.\_-\]\*exceeded/);
  assert.match(downloader, /timed\[\[:space:\]\.\_-\]\*out/);
  assert.match(downloader, /HTTP 429/);
  assert.match(downloader, /rate limit exceeded/);
  assert.match(downloader, /secondary rate limit/);
  assert.doesNotMatch(downloader, /HTTP 403/);
  assert.match(downloader, /HTTP 5\[0-9\]\[0-9\]/);
  assert.match(downloader, /\^\(408\|425\|429\|5\[0-9\]\[0-9\]\)\$/);
  assert.match(downloader, /retryable=false/);
  assert.match(downloader, /\[ "\$retryable" != true \]/);
  assert.doesNotMatch(downloader, /gh api/);
  assert.match(downloader, /sleep "\$\(\(attempt \* 5\)\)"/);
  assert.match(downloader, /return 1\b/);
  assert.match(source, /for helper in corpus-github-pat google-service-account-token remote-config-template-url fetch-with-ref-timeout; do/);
  assert.match(source, /download_and_check "generator\/scripts\/lib\/\$helper\.mjs" "\$helper_dir\/generator\/scripts\/lib\/\$helper\.mjs"/);
  assert.match(source, /download_and_check 'scripts\/lib\/corpus-repository\.mjs' "\$helper_dir\/scripts\/lib\/corpus-repository\.mjs"/);
});

test('#1604: i due ingressi dell auto-merge usano lo stesso downloader', () => {
  assert.equal(downloaderBlock(source), downloaderBlock(nativeSource));
});

const pullRequest = (overrides = {}) => ({
  number: 42,
  draft: false,
  auto_merge: null,
  base: { ref: 'main' },
  head: { ref: 'feature' },
  ...overrides,
});

test('il filtro sweep applica base/head e fallisce chiuso su shape incompleto', () => {
  const cases = [
    {
      name: 'PR main normale',
      payload: [[pullRequest()]],
      expected: [42],
    },
    {
      name: 'PR su base diversa',
      payload: [[pullRequest({ base: { ref: 'release' } })]],
      expected: [],
    },
    {
      name: 'PR lockstep esclusa dal percorso generico',
      payload: [[pullRequest({ head: { ref: 'engine-lockstep-auto' } })]],
      expected: [],
    },
    {
      name: 'draft esclusa',
      payload: [[pullRequest({ draft: true })]],
      expected: [],
    },
    {
      name: 'PR già arruolata esclusa',
      payload: [[pullRequest({ auto_merge: { merge_method: 'squash' } })]],
      expected: [],
    },
    {
      name: 'pagine vuote valide',
      payload: [[], []],
      expected: [],
    },
  ];

  for (const { name, payload, expected } of cases) {
    assert.deepEqual(enrollablePullRequestNumbers(payload), expected, name);
  }

  const noAutoMerge = pullRequest();
  delete noAutoMerge.auto_merge;
  const malformed = [
    ['payload non-array', null],
    ['pagina non-array', [{}]],
    ['PR non-object', [[null]]],
    ['PR senza base/head', [[{ number: 42, draft: false, auto_merge: null }]]],
    ['PR senza auto_merge', [[noAutoMerge]]],
  ];
  for (const [name, payload] of malformed) {
    assert.throws(() => enrollablePullRequestNumbers(payload), TypeError, name);
  }
});

test('il tree helper scaricato dallo sweep si importa senza dipendenze omesse', async () => {
  const helperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'frontaliere-native-gate-'));
  fs.mkdirSync(path.join(helperRoot, 'lib'));
  const files = [
    ['scripts/ci/native-automerge-gate.mjs', 'native-automerge-gate.mjs'],
    ['scripts/ci/review-test-policy.mjs', 'review-test-policy.mjs'],
    ['scripts/ci/lib/fetchPrFiles.mjs', 'lib/fetchPrFiles.mjs'],
    ['scripts/ci/lib/vitestCheck.mjs', 'lib/vitestCheck.mjs'],
    ['scripts/ci/lib/constants.mjs', 'lib/constants.mjs'],
    ['scripts/ci/lib/transport-pr.mjs', 'lib/transport-pr.mjs'],
    ['scripts/ci/native-automerge-sweep-policy.mjs', 'native-automerge-sweep-policy.mjs'],
  ];
  try {
    for (const [from, to] of files) {
      fs.copyFileSync(path.join(ROOT, from), path.join(helperRoot, to));
    }
    const suffix = `?fixture=${Date.now()}-${Math.random()}`;
    const gate = await import(`${pathToFileURL(path.join(helperRoot, 'native-automerge-gate.mjs')).href}${suffix}`);
    const policy = await import(`${pathToFileURL(path.join(helperRoot, 'native-automerge-sweep-policy.mjs')).href}${suffix}`);
    assert.equal(typeof gate.evaluateNativeAutoMerge, 'function');
    assert.equal(typeof gate.nativeAutoMergeArgs, 'function');
    assert.equal(typeof policy.enrollablePullRequestNumbers, 'function');
    assert.equal(typeof policy.requiredCheckDecision, 'function');
    assert.equal(typeof policy.allChecksDecision, 'function');
  } finally {
    fs.rmSync(helperRoot, { recursive: true, force: true });
  }
});

test('il lettore del PAT scaricato dallo sweep si importa col layout del repo', async () => {
  // Il catch dello sweep trasformava un import fallito in «PAT unavailable»:
  // `corpus-github-pat.mjs` importa `../../../scripts/lib/corpus-repository.mjs`,
  // che lo sweep non scaricava (run 47520360269 e 47521245442).
  const helperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'frontaliere-sweep-pat-'));
  const files = [
    'generator/scripts/lib/corpus-github-pat.mjs',
    'generator/scripts/lib/google-service-account-token.mjs',
    'generator/scripts/lib/remote-config-template-url.mjs',
    'generator/scripts/lib/fetch-with-ref-timeout.mjs',
    'scripts/lib/corpus-repository.mjs',
    'scripts/ci/mint-app-token.mjs',
    'scripts/lib/githubApiHeaders.mjs',
  ];
  try {
    for (const rel of files) {
      assert.ok(source.includes(rel) || source.includes(` ${path.basename(rel, '.mjs')}`),
        `${rel} non e' scaricato dallo sweep`);
      fs.mkdirSync(path.dirname(path.join(helperRoot, rel)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), path.join(helperRoot, rel));
    }
    const suffix = `?fixture=${Date.now()}-${Math.random()}`;
    const pat = await import(`${pathToFileURL(path.join(helperRoot, 'generator/scripts/lib/corpus-github-pat.mjs')).href}${suffix}`);
    const mint = await import(`${pathToFileURL(path.join(helperRoot, 'scripts/ci/mint-app-token.mjs')).href}${suffix}`);
    assert.equal(typeof pat.readCorpusGitHubPat, 'function');
    assert.equal(typeof mint.hasDataRefreshWrite, 'function');
    assert.match(source, /NATIVE_AUTOMERGE_HELPER_DIR \+ '\/generator\/scripts\/lib\/corpus-github-pat\.mjs'/);
  } finally {
    fs.rmSync(helperRoot, { recursive: true, force: true });
  }
});

test('lo sweep usa prima il token App e il PAT owner solo come riserva', () => {
  assert.match(source, /APP_ID: \$\{\{ secrets\.APP_ID \}\}/);
  assert.match(source, /APP_PRIVATE_KEY: \$\{\{ secrets\.APP_PRIVATE_KEY \}\}/);
  assert.match(source, /process\.env\.APP_TOKEN_DATA_REFRESH === 'true'/);
  assert.match(source, /\[appToken, patToken\]\.filter\(Boolean\)/);
  assert.match(source, /GH_TOKEN="\$FALLBACK_GH_TOKEN"/);
  // Senza nessuna delle due identita' lo sweep non arruola: mai GITHUB_TOKEN.
  assert.doesNotMatch(source, /GH_TOKEN: \$\{\{ (?:secrets\.GITHUB_TOKEN|github\.token) \}\}/);
});
