import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const readWorkflow = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');
const L11_MARKER = /<!-- L11_ISSUE_CONTRACT:\s*(\{.*\})\s*-->/ms;
const L11_MARKER_SOURCE = 'const marker = /<!-- L11_ISSUE_CONTRACT:\\s*(\\{.*\\})\\s*-->/ms.exec(body);';

test('L11 triage legge il contratto machine-readable prima del classificatore generico', () => {
  const events = readWorkflow('issue-triage.yml');
  const sweep = readWorkflow('issue-triage-sweep.yml');
  const normalizeAt = sweep.indexOf('Normalize L11 issue contracts');
  const sweepAt = sweep.indexOf('Triage sweep (recover orphaned issues');

  assert.ok(normalizeAt >= 0, 'manca la normalizzazione L11');
  assert.ok(sweepAt >= 0 && normalizeAt < sweepAt, 'L11 deve essere normalizzato prima dello sweep');
  assert.match(sweep, /candidateId/);
  assert.match(sweep, /sourceRecordId/);
  assert.match(sweep, /candidateTtlHours/);
  assert.ok(
    sweep.includes(L11_MARKER_SOURCE),
    'il lettore deve chiudere il JSON esterno anche con ttl annidato',
  );
  assert.match(sweep, /expires > Date\.now\(\)/);
  assert.match(events, /contract\.route === 'bounded-fix-queue'/);
  assert.match(sweep, /c\.remediationPr === null/);
  assert.match(sweep, /--add-label operations-audit-review/);
  assert.match(sweep, /fs\.readFileSync\(process\.argv\[2\], 'utf8'\)/);
  assert.doesNotMatch(sweep, /node --input-type=module - "\$body"/);
  assert.match(events, /printf '%s' "\$body" \| node scripts\/lib\/classify-issue\.mjs "\$title" "\$labels_json" --body-stdin/);
  assert.doesNotMatch(events + sweep, /--add-label\s+needs-human/);
  assert.doesNotMatch(events, /id-token:\s+write/);
});

test('il marker L11 attraversa JSON multilinea e distingue assente da JSON invalido', () => {
  const workflows = [readWorkflow('issue-fix.yml'), readWorkflow('issue-triage.yml'), readWorkflow('issue-triage-sweep.yml')];
  const matcherCount = workflows.reduce(
    (count, workflow) => count + workflow.split(L11_MARKER_SOURCE).length - 1,
    0,
  );
  assert.equal(matcherCount, 4, 'tutte le copie del matcher L11 devono usare dotall');
  for (const workflow of workflows) {
    assert.match(workflow, /fs\.readFileSync\(process\.argv\[2\], 'utf8'\)/);
    assert.doesNotMatch(workflow, /node --input-type=module - "\$(?:body|ISSUE_BODY)"/);
  }

  const parseMarker = (body) => {
    const marker = L11_MARKER.exec(body);
    if (!marker) return { present: false, valid: false };
    try {
      JSON.parse(marker[1]);
      return { present: true, valid: true };
    } catch {
      return { present: true, valid: false };
    }
  };

  const multiline = [
    '<!-- L11_ISSUE_CONTRACT: {',
    '  "schemaVersion": 1,',
    '  "ttl": {',
    '    "hours": 24',
    '  }',
    '} -->',
  ].join('\n');
  const invalid = '<!-- L11_ISSUE_CONTRACT: {\n  "schemaVersion": 1,\n} -->';

  assert.deepEqual(parseMarker(multiline), { present: true, valid: true });
  assert.deepEqual(parseMarker('Issue senza contratto L11.'), { present: false, valid: false });
  assert.deepEqual(parseMarker(invalid), { present: true, valid: false });
});

test('issue-fix richiede il contratto L11 eleggibile e pubblica la prova PR dopo la consegna', () => {
  const workflow = readWorkflow('issue-fix.yml');

  assert.match(workflow, /l11_contract:/);
  assert.match(workflow, /needs: l11_contract/);
  assert.match(workflow, /needs\.l11_contract\.outputs\.allowed == 'true'/);
  assert.match(workflow, /L11_REMEDIATION_PR/);
  assert.match(workflow, /candidateId: contract\.candidateId/);
  assert.match(workflow, /sourceRecordId: contract\.sourceRecordId/);
  assert.match(workflow, /c\.remediationPr === null/);
  assert.match(workflow, /--remove-label agent:fix --remove-label agent:fix-queued/);
  const fixAt = workflow.indexOf('\n  fix:\n');
  assert.ok(fixAt > workflow.indexOf('  l11_contract:'));
  assert.doesNotMatch(workflow.slice(0, fixAt), /id-token:\s+write/);
  assert.match(workflow.slice(fixAt), /needs: l11_contract[\s\S]*?\n    permissions:\n(?:      [^\n]+\n)*?      id-token: write\n    steps:/);
});
