import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readDesign } from './exports.ts';
import { checkCapacitor, compareDesigns } from './acceptance.ts';

const load = (name: string) => readDesign(new URL(`../eda-cli-validation/${name}`, import.meta.url));
const baseline = load('renumber/baseline');

test('纯位号重排保留物料和连线', () => {
  const revision = load('renumber/renumbered');
  const report = compareDesigns(baseline, revision);
  assert.equal(report.renumbered.length, 33);
  assert.equal(report.oldToNew.get('C1'), 'C1001');
  assert.equal(report.oldToNew.get('U3'), 'U1003');
  assert.deepEqual(report.connectivity, { added: [], removed: [] });
  assert.deepEqual(report.materialChanges, []);
  const changedNets = report.connectivity.added.length + report.connectivity.removed.length;
  console.log(`位号变更 ${report.renumbered.length}，连线变更 ${changedNets}，物料变更 ${report.materialChanges.length}`);
});

test('C2 改值完成，BOM 仍指向旧规格', () => {
  const revision = load('catalog-mismatch/revised');
  const comparison = compareDesigns(baseline, revision);
  const catalog = JSON.parse(readFileSync(new URL('../eda-cli-validation/catalog-mismatch/catalog.json', import.meta.url), 'utf8'));
  const result = checkCapacitor(revision, comparison, { designator: 'C2', expected: '0.1uF' }, catalog);
  assert.equal(result.reference, 'C2');
  assert.equal(result.schematic.status, 'pass');
  assert.equal(result.schematic.observed, '100nF');
  assert.equal(result.material.status, 'fail');
  assert.equal(result.material.supplierPart, 'C169112');
  assert.equal(result.material.bomDisplayedValue, '100nF');
  assert.equal(result.material.evidence?.capacitance, '10nF');
  assert.deepEqual(comparison.connectivity, { added: [], removed: [] });
  assert.deepEqual(comparison.materialChanges, []);
  console.log(`C2 改值通过（${result.schematic.observed}），BOM 料号 ${result.material.supplierPart} 规格不一致（${result.material.evidence?.capacitance}）`);
});

test('C1 缺少独立物料规格证据时返回待确认', () => {
  const revision = load('value-mismatch/revised');
  const result = checkCapacitor(revision, compareDesigns(baseline, revision),
    { designator: 'C1', expected: '100nF' }, []);
  assert.equal(result.schematic.status, 'pass');
  assert.equal(result.schematic.observed, '100nF');
  assert.equal(result.material.supplierPart, 'C263197');
  assert.equal(result.material.status, 'indeterminate');
  assert.equal(result.material.evidence, undefined);
  console.log(`C1 改值通过（${result.schematic.observed}），BOM 料号 ${result.material.supplierPart} 的规格待确认`);
});
