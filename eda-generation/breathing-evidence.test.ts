import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareBom, readBom } from '../eda-acceptance/exports.ts';
import { parseCircuit, verifyNoConnect, verifySchematic } from './circuit.ts';
import { verifyRouting, verifyRoutingWidths } from './verify-routing.ts';

const fixture = new URL('./examples/555-breathing-verified/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, fixture), 'utf8');

test('555 练习的实际网表、物料和重开 PCB 符合电路定义', () => {
  const plan = parseCircuit(JSON.parse(read('circuit.json')));
  assert.deepEqual(plan, JSON.parse(read('../555-breathing.json')));
  const build = JSON.parse(read('result.json'));
  const routed = JSON.parse(read('pcb/result.json'));
  const schematic = read('schematic.net');
  const bom = readBom(read('bom.tsv'));

  assert.equal(build.status, 'pass');
  assert.deepEqual(build.erc, { errors: 0, warnings: 0, unknown: 0 });
  assert.equal(verifySchematic(plan, schematic).status, 'pass');
  assert.equal(verifyNoConnect(plan, build.noConnectVerification.observed).status, 'pass');
  assert.equal(bom.size, plan.components.length);
  for (const part of plan.components) assert.equal(bom.get(part.ref)?.supplierPart, part.lcsc, part.ref);
  assert.equal(compareBom(bom, readBom(read('pcb/bom.tsv'))).status, 'pass');

  assert.equal(routed.status, 'pass');
  assert.equal(verifyRouting(schematic, routed.reopenedInspection).status, 'pass');
  assert.equal(verifyRoutingWidths(plan.nets, routed.reopenedInspection.copper).status, 'pass');
  assert.equal(routed.outlineVerified, true);
  assert.equal(routed.placementVerified, true);
  const metrics = JSON.parse(read('metrics.json'));
  assert.ok(Math.abs(metrics.breathingPeriodSeconds - 3.05) < 0.01);
  assert.ok(Math.abs(metrics.pwmCarrierHz - 2186) < 1);
});
