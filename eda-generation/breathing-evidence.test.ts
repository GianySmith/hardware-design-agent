import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareBom, readBom } from '../eda-acceptance/exports.ts';
import { parseCircuit, verifyNoConnect, verifySchematic } from './circuit.ts';
import { verifyRouting, verifyRoutingWidths } from './verify-routing.ts';
import { breathingMetrics } from './examples/breathing-metrics.ts';
import { verifyPreservation } from './pcb-preservation.ts';

const fixture = new URL('./examples/555-breathing-layout-verified/', import.meta.url);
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

test('实导图纸把两组定时器控制端的网络标签分别放开', () => {
  const page = read('pcb/project/sch/Schematic1/P1.esch2');
  const labels = page.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith('{"type":"ATTR",') || !line.includes('"key":"NET"')) return [];
    const record = JSON.parse(line.slice(line.indexOf('||') + 2).replace(/\|$/, ''));
    return record.valueVisible ? [record] : [];
  });
  const positions = (net: string) => labels.filter(label => label.value === net)
    .map(label => [label.x, label.y]).sort(([x1], [x2]) => x1 - x2);
  assert.deepEqual(positions('SLOW_CTRL'), [[880, 605], [935, 650]]);
  assert.deepEqual(positions('FAST_CTRL'), [[880, 265], [935, 320]]);
});

test('555 改版用实际阻值计算载波，只接受明确获准的新增端点', () => {
  const netlist = read('schematic.net');
  const bom = read('bom.tsv').replace(/33kΩ/g, '47kΩ');
  const updated = breathingMetrics(netlist, bom, { resistances: { R7: 47000 } });
  assert.equal(updated.status, 'calculated');
  assert.ok(Math.abs(updated.pwmCarrierHz - 1534.8) < 1);
  assert.equal(breathingMetrics(netlist, bom).status, 'fail');

  const probeNetlist = netlist.replace(/^(C5-1[^\r\n]*)/m, '$1\nTP1-1 KEYSTONE5014-1 Passive');
  const probe = breathingMetrics(probeNetlist, bom,
    { resistances: { R7: 47000 }, addedPins: new Map([['SLOW_CTRL', ['TP1-1']]]) });
  assert.equal(probe.status, 'calculated');
  assert.equal(breathingMetrics(probeNetlist, bom, { resistances: { R7: 47000 } }).status, 'fail');
});

test('实跑 555 换料的重开快照保留全部旧铜线、过孔和板框', () => {
  const evidence = new URL('./examples/555-incremental-verified/r7/', import.meta.url);
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, evidence), 'utf8'));
  const before = json('pcb-before.json');
  const after = json('pcb/pcb-after.json');
  const result = json('result.json');
  const pcb = json('pcb/result.json');
  const preservation = verifyPreservation(before, after, ['R7']);
  assert.equal(preservation.status, 'pass');
  assert.equal(preservation.copperCount, 320);
  assert.equal(preservation.viaCount, 26);
  assert.equal(pcb.reopenedInspection.drc.totalCount, 0);
  assert.equal(pcb.reopenedInspection.ratlines.total, 0);
  assert.equal(result.breathingMetrics.after.actualMaterial.R7.supplierPart, 'C25819');
  assert.ok(Math.abs(result.breathingMetrics.after.pwmCarrierHz - 1534.8) < 1);
});

test('实跑 555 测试点只在 SLOW_CTRL 新增铜线与过孔', () => {
  const evidence = new URL('./examples/555-incremental-verified/testpoint/', import.meta.url);
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, evidence), 'utf8'));
  const before = json('pcb-before.json');
  const after = json('pcb/pcb-after.json');
  const pcb = json('pcb/result.json');
  const preservation = verifyPreservation(before, after, [], { ref: 'TP1', nets: ['SLOW_CTRL'] });
  assert.equal(preservation.status, 'pass');
  assert.equal(before.copper.length, 320);
  assert.equal(before.vias.length, 26);
  assert.equal(preservation.addedCopper?.length, 5);
  assert.equal(preservation.addedVias?.length, 1);
  assert.equal(pcb.reopenedInspection.drc.totalCount, 0);
  assert.equal(pcb.reopenedInspection.ratlines.total, 0);
  assert.equal(json('result.json').breathingMetrics.after.status, 'calculated');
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
