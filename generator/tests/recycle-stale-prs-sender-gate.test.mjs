import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ISSUE_FIX = readFileSync(new URL('../../.github/workflows/issue-fix.yml', import.meta.url), 'utf8');

function gateAllows(block, login) {
  if (!block.includes("github.event.label.name == 'agent:fix'")) return false;
  if (login === 'claude[bot]') return block.includes("startsWith(github.event.sender.login, 'claude')");
  return block.includes(`github.event.sender.login == '${login}'`);
}

test('App handoff percorre entrambi i gate issue-fix, mentre il sender GitHub token resta escluso', () => {
  const contractStart = ISSUE_FIX.indexOf('l11_contract:');
  const fixStart = ISSUE_FIX.indexOf('\n  fix:', contractStart);
  assert.ok(contractStart >= 0 && fixStart > contractStart);
  const contract = ISSUE_FIX.slice(contractStart, fixStart);
  const fix = ISSUE_FIX.slice(fixStart);
  for (const login of ['frontaliere-automation[bot]', 'nanakokyobashi-rgb', 'valerielinc-ops', 'claude[bot]']) {
    assert.equal(gateAllows(contract, login), true, `${login} contract gate`);
    assert.equal(gateAllows(fix, login), true, `${login} fixer gate`);
  }
  for (const block of [contract, fix]) {
    assert.equal(gateAllows(block, 'github-actions[bot]'), false);
    assert.match(block, /github\.event\.sender\.login/);
  }
});
