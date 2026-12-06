import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { CatalogEntry } from './acceptance.ts';
import { readDesign } from './exports.ts';
import { evaluateRequirements, parseRequirements } from './requirements.ts';

const cases = new URL('../eda-cli-validation/catalog-mismatch/', import.meta.url);
const load = (version: string) => readDesign(new URL(`recheck-exports/${version}`, cases));
const baseline = load('baseline');
const saved = JSON.parse(readFileSync(new URL('recheck-plan.json', cases), 'utf8'));
const plan = parseRequirements(JSON.stringify(saved.plan), baseline);
const catalog: CatalogEntry[] = JSON.parse(readFileSync(new URL('catalog.json', cases), 'utf8'));

test('同一份检查项验收三个真实工程版本', () => {
  const first = evaluateRequirements(baseline, load('revised'), plan, catalog);
  const fixed = evaluateRequirements(baseline, load('corrected'), plan, catalog);
  const regression = evaluateRequirements(baseline, load('regression'), plan, catalog);
  assert.deepEqual([first.status, fixed.status, regression.status], ['fail', 'pass', 'fail']);
  assert.equal(first.checks.find(check => check.type === 'set_value')?.material?.supplierPart, 'C169112');
  const replacement = fixed.checks.find(check => check.type === 'allow_material_replacement')?.replacement;
  assert.equal(replacement?.after?.supplierPart, 'C168753');
  assert.equal(replacement?.before?.footprint, replacement?.after?.footprint);
  assert.equal(replacement?.physicalPackage, 'pass');
  assert.deepEqual(fixed.unapproved?.material, []);
  assert.equal(regression.checks.find(check => check.type === 'set_value')?.status, 'pass');
  assert.deepEqual(regression.checks.find(check => check.type === 'keep_connectivity')?.swaps?.[0]?.pins, [
    { baseline: 'P2-1', revised: 'P2-1', from: 'SDA', to: 'SCL' },
    { baseline: 'P2-2', revised: 'P2-2', from: 'SCL', to: 'SDA' },
  ]);
});

test('同一修正版只改标称值时，真实物料规格通过，但换料未经授权', () => {
  const checks = plan.checks.filter(check => check.type !== 'allow_material_replacement');
  const report = evaluateRequirements(baseline, load('corrected'), { ...plan, checks }, catalog);
  assert.equal(report.checks.find(check => check.type === 'set_value')?.status, 'pass');
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.unapproved?.material.map(change => change.before), ['C2']);
  assert.throws(() => parseRequirements(JSON.stringify({
    checks: [{ type: 'allow_material_replacement', designator: 'C2' }], questions: [],
  }), baseline), /同一基准位号/);
});

test('缺少封装证据时待确认，EDA 封装不符时换料失败', () => {
  const revision = load('corrected');
  const missingPackage = catalog.map(entry => ({ ...entry, package: undefined }));
  const unknown = evaluateRequirements(baseline, revision, plan, missingPackage);
  assert.equal(unknown.status, 'indeterminate');
  assert.equal(unknown.pendingMaterial?.[0]?.before, 'C2');
  assert.deepEqual(unknown.unapproved?.material, []);

  const material = revision.materials.get('C2')!;
  revision.materials.set('C2', { ...material, footprint: 'different-footprint' });
  const wrongFootprint = evaluateRequirements(baseline, revision, plan, catalog);
  assert.equal(wrongFootprint.status, 'fail');
  assert.equal(wrongFootprint.unapproved?.material[0]?.before, 'C2');
});

test('指定的基准容值不符时，目标容值通过也不能归因为获准改值', () => {
  const checks = plan.checks.map(check => check.type === 'set_value' ? { ...check, previous: '22nF' } : check);
  const report = evaluateRequirements(baseline, load('corrected'), { ...plan, checks }, catalog);
  const value = report.checks.find(check => check.type === 'set_value');
  assert.equal(value?.schematic?.status, 'pass');
  assert.equal(value?.previous?.status, 'fail');
  assert.equal(report.unapproved?.values[0]?.before, 'C2');
  assert.equal(report.status, 'fail');
});
