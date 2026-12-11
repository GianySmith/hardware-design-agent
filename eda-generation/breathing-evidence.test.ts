import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareBom, readBom } from '../eda-acceptance/exports.ts';
import { parseCircuit, verifyNoConnect, verifySchematic } from './circuit.ts';
import { verifyRouting, verifyRoutingWidths } from './verify-routing.ts';
import { breathingMetrics } from './examples/breathing-metrics.ts';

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
  const metrics = breathingMetrics(routed.reopenedInspection.netlist, read('pcb/bom.tsv'));
  assert.equal(metrics.status, 'calculated');
  assert.ok(Math.abs(metrics.breathingPeriodSeconds - 3.05) < 0.01);
  assert.ok(Math.abs(metrics.pwmCarrierHz - 2186) < 1);
});

test('即使错误接线写进了生成计划，独立检查仍拒绝比较器反接', () => {
  const plan = parseCircuit(JSON.parse(read('circuit.json')));
  const oppositePin = new Map([['U4.3', 'U4.4'], ['U4.4', 'U4.3']]);
  for (const net of plan.nets) net.pins = net.pins.map(pin => oppositePin.get(pin) ?? pin);
  const swapped = read('schematic.net').replace(/^U4-[34](?=\s)/gm, pin => pin === 'U4-3' ? 'U4-4' : 'U4-3');
  assert.equal(verifySchematic(plan, swapped).status, 'pass');
  const checked = breathingMetrics(swapped, read('bom.tsv'));
  assert.equal(checked.status, 'fail');
  assert.deepEqual(checked.checks.filter(item => item.status === 'fail').map(item => item.id),
    ['envelope_threshold_trigger_and_comparator', 'carrier_threshold_trigger_and_comparator']);
});

test('连接未变化时独立拒绝 CC 电阻规格错误', () => {
  const report = breathingMetrics(read('schematic.net'), read('bom.tsv').replace(/5\.1kΩ/g, '51kΩ'));
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.checks.filter(item => item.status === 'fail').map(item => item.id), ['R1_value', 'R2_value']);
});

test('温感线与电池地互换分别标出接地和温感路径错误', () => {
  const swapped = read('schematic.net').replace(/^J2-[23](?=\s)/gm, pin => pin === 'J2-2' ? 'J2-3' : 'J2-2');
  const report = breathingMetrics(swapped, read('bom.tsv'));
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.checks.filter(item => item.status === 'fail').map(item => item.id),
    ['ground_usb100_charge_enable', 'external_battery_thermistor', 'separate_power_and_temperature_nets']);
});
