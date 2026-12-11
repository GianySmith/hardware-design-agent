import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseCircuit } from './circuit.ts';
import { planSchematicWiring } from './schematic-wiring.ts';
import type { SchematicGeometry } from './schematic-wiring.ts';

const sample = new URL('./examples/rc-generated/', import.meta.url);
const plan = parseCircuit(JSON.parse(readFileSync(new URL('circuit.json', sample), 'utf8')));
const geometry: SchematicGeometry[] = JSON.parse(readFileSync(new URL('result.json', sample), 'utf8')).geometry;
const original = planSchematicWiring(plan, geometry, { wires: [], labels: [] }, false);
const first = original.steps[0];
const second = original.steps[1];
const wires = [{ id: 'one', line: first.line }, { id: 'two', line: second.line }];
const labels = [{ id: 'label-one', parent: 'one', net: first.net, x: first.line[2], y: first.line[3], rotation: 0, visible: true }];

test('断点恢复复用已有导线和标签，仅补缺失的图元', () => {
  const recovered = planSchematicWiring(plan, geometry, { wires, labels }, true);
  assert.equal(recovered.reusedWires, 2);
  assert.equal(recovered.reusedLabels, 1);
  assert.equal(recovered.steps.length, original.steps.length - 1);
  assert.deepEqual(recovered.steps[0], { ...second, needsWire: false });
  assert.ok(recovered.steps.slice(1).every(step => step.needsWire));
});

test('新增分支、重复导线或已改标签的草稿拒绝自动续接', () => {
  assert.throws(() => planSchematicWiring(plan, geometry, { wires: [...wires, { id: 'extra', line: [0, 0, 20, 0] }], labels }, true), /导线/);
  assert.throws(() => planSchematicWiring(plan, geometry, { wires: [...wires, { ...wires[0], id: 'duplicate' }], labels }, true), /重复/);
  assert.throws(() => planSchematicWiring(plan, geometry, { wires, labels: [{ ...labels[0], net: 'INCORRECT' }] }, true), /标签/);
});
