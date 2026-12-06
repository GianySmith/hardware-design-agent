import assert from 'node:assert/strict';
import test from 'node:test';
import { compareDesigns } from './acceptance.ts';
import { readDesign } from './exports.ts';
import { evaluateRequirements, parseRequirements } from './requirements.ts';

const load = (name: string) => readDesign(new URL(`../eda-cli-validation/i2c/${name}`, import.meta.url));
const baseline = load('baseline');
const plan = parseRequirements(JSON.stringify({ checks: [
  { type: 'keep_connectivity', networks: ['SDA', 'SCL'] }, { type: 'allow_renumber' },
], questions: [] }), baseline);

test('真实 I²C 工程只重排位号时通过连线验收', () => {
  const revision = load('renumbered');
  const report = evaluateRequirements(baseline, revision, plan, []);
  assert.equal(report.status, 'pass');
  assert.deepEqual(compareDesigns(baseline, revision).renumbered, [
    { before: 'P1', after: 'P101' }, { before: 'P2', after: 'P102' },
  ]);
  assert.deepEqual(compareDesigns(baseline, revision).swaps, []);
});

test('真实 I²C 工程重排后仍准确归因 SDA/SCL 接反', () => {
  const revision = load('swapped');
  const report = evaluateRequirements(baseline, revision, plan, []);
  const connectivity = report.checks.find(check => check.type === 'keep_connectivity');
  assert.equal(report.status, 'fail');
  assert.equal(connectivity?.status, 'fail');
  assert.deepEqual(report.unapproved?.renumbered, []);
  assert.ok(connectivity && 'swaps' in connectivity);
  assert.deepEqual(connectivity.swaps, [{
    baselineDevice: 'P2', revisedDevice: 'P102', pins: [
      { baseline: 'P2-1', revised: 'P102-1', from: 'SDA', to: 'SCL' },
      { baseline: 'P2-2', revised: 'P102-2', from: 'SCL', to: 'SDA' },
    ],
  }]);
});
