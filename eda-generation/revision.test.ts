import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCircuit, verifySchematic } from './circuit.ts';
import { readBom } from '../eda-acceptance/exports.ts';
import { parseRevision, revisionPlan, verifySchematicRevision } from './revision.ts';
import { parseElectricalValue, rcMetrics } from './rc-metrics.ts';
import type { PartSpecification } from './rc-metrics.ts';
import { verifyPreservation } from './pcb-preservation.ts';
import type { PcbSnapshot } from './pcb-preservation.ts';
import { verifyRouting } from './verify-routing.ts';

const read = (name: string) => readFileSync(new URL('./examples/' + name, import.meta.url), 'utf8');
const baseline = parseCircuit(JSON.parse(read('rc-generated/circuit.json')));
const request = parseRevision(JSON.parse(read('rc-revision.json')), baseline);
const generated = JSON.parse(read('rc-generated/result.json'));
const specs: PartSpecification[] = generated.parts.map((part: any) => ({ ref: part.ref, lcsc: part.lcsc,
  value: part.device.otherProperty.Value ?? '', tolerance: part.device.otherProperty.Tolerance ?? '',
  manufacturerPart: part.device.otherProperty['Manufacturer Part'], footprint: part.device.footprint.name }));

test('改版仅生成指定物料变化，保留全部连接和位置；拒绝多余修改字段', () => {
  const revised = revisionPlan(baseline, request);
  assert.equal(revised.components.find(part => part.ref === 'R1')!.lcsc, 'C58594');
  const restored = structuredClone(revised);
  restored.requirement = baseline.requirement;
  restored.components.find(part => part.ref === 'R1')!.lcsc = 'C176465';
  assert.deepEqual(restored, baseline);
  assert.throws(() => parseRevision({ ...request, move: 'P1' }, baseline), /未支持/);
  assert.throws(() => parseRevision({ ...request, replacements: [{ ...request.replacements[0], ref: 'R99' }] }, baseline), /不存在/);
  const before = generated.geometry.map((part: any) => part.part);
  const after = structuredClone(before);
  const r1 = after.find((part: any) => part.designator === 'R1');
  r1.properties['Supplier Part'] = 'C58594'; r1.properties.Value = '20kΩ';
  assert.equal(verifySchematicRevision(before, after, request).status, 'pass');
  after.find((part: any) => part.designator === 'C1').properties.Value = '10nF';
  assert.equal(verifySchematicRevision(before, after, request).status, 'fail');
  r1.primitiveId = 'new-identity';
  assert.ok(verifySchematicRevision(before, after, request).problems.some(message => message.includes('身份')));
});

test('由真实网表、BOM 和独立库规格计算 RC 指标，拒绝旧规格和错误拓扑', () => {
  const metric = rcMetrics(read('rc-generated/schematic.net'), read('rc-generated/bom.tsv'), specs, request.rcLowPass!);
  assert.equal(metric.status, 'calculated');
  if (metric.status !== 'calculated') throw Error(metric.reason);
  assert.ok(Math.abs(metric.nominalHz - 1591.5494309189535) < 1e-6);
  assert.ok(metric.toleranceOnlyRangeHz!.minimum < metric.nominalHz);
  assert.equal(rcMetrics(read('rc-generated/schematic.net'), read('rc-generated/bom.tsv'),
    specs.map(spec => spec.ref === 'R1' ? { ...spec, value: '20kΩ' } : spec), request.rcLowPass!).status, 'indeterminate');
  assert.equal(rcMetrics(read('rc-generated/schematic.net').replace('R1-2', 'R1-3'),
    read('rc-generated/bom.tsv'), specs, request.rcLowPass!).status, 'indeterminate');
  assert.equal(parseElectricalValue('1MΩ', 'R'), 1e6);
  assert.ok(Math.abs(parseElectricalValue('100nF', 'C')! - 1e-7) < 1e-20);
  assert.equal(parseElectricalValue('0', 'R'), undefined);
  assert.equal(parseElectricalValue('105', 'C'), undefined);
});

test('PCB 保留检查检出相同段数的铜线挪动、身份变化和板框重复', () => {
  const before: PcbSnapshot = { components: [{ id: 'part1', uid: 'uid1', ref: 'R1', x: 10, y: 20, rotation: 90, layer: 1 }],
    copper: [{ id: 'line1', startX: 10, endX: 30, width: 10, net: 'OUT', layer: 1 }], vias: [],
    outlines: [{ id: 'outline1', polygon: [0, 0, 'L', 100, 0, 100, 100, 0, 0] }] };
  assert.equal(verifyPreservation(before, structuredClone(before)).status, 'pass');
  const moved = structuredClone(before); moved.copper[0].endX = 31;
  assert.equal(verifyPreservation(before, moved).preserved.copper, false);
  const identity = structuredClone(before); identity.components[0].uid = 'new';
  assert.equal(verifyPreservation(before, identity).preserved.components, false);
  const recreated = structuredClone(before); recreated.components[0].id = 'new-id';
  assert.equal(verifyPreservation(before, recreated).status, 'fail');
  assert.equal(verifyPreservation(before, recreated, ['R1']).status, 'pass');
  recreated.components[0].x++;
  assert.equal(verifyPreservation(before, recreated, ['R1']).status, 'fail');
  recreated.components[0].x--; recreated.components[0].uid = '';
  assert.equal(verifyPreservation(before, recreated, ['R1']).status, 'fail');
  const duplicated = structuredClone(before); duplicated.outlines.push({ ...duplicated.outlines[0], id: 'outline2' });
  assert.equal(verifyPreservation(before, duplicated).preserved.outlines, false);
  assert.equal(verifyPreservation({ ...before, copper: [] }, { ...before, copper: [] }).status, 'fail');
});

test('新增测试点只扩展指定网络，旧布线须逐段保留', () => {
  const additionRequest = parseRevision(JSON.parse(read('rc-add-test-point.json')), baseline);
  const expected = revisionPlan(baseline, additionRequest);
  assert.deepEqual(expected.components.slice(0, -1), baseline.components);
  assert.deepEqual(expected.nets, baseline.nets.map(net => net.name === 'OUT'
    ? { ...net, pins: [...net.pins, 'TP1.1'] } : net));
  assert.throws(() => parseRevision({ ...additionRequest, addition: { ...additionRequest.addition!, ref: 'P2' } }, baseline), /位号/);
  assert.throws(() => parseRevision({ ...additionRequest, addition: { ...additionRequest.addition!,
    connections: [{ pin: '1', net: 'UNKNOWN' }] } }, baseline), /基准工程/);

  const before = JSON.parse(read('rc-revised/pcb-before.json')) as PcbSnapshot;
  const after = structuredClone(before);
  const scope = { ref: 'TP1', nets: ['OUT'] };
  after.components.push({ id: 'test-point', uid: 'test-point-identity', ref: 'TP1', x: 984, y: -787, rotation: 0, layer: 1 });
  const added = { id: 'test-point-copper', net: 'OUT', startX: 900, endX: 984, layer: 1 };
  after.copper.push(added);
  assert.deepEqual(verifyPreservation(before, after, [], scope).addedCopper, [added]);
  assert.equal(verifyPreservation(before, after, [], scope).status, 'pass');
  added.net = 'GND';
  assert.equal(verifyPreservation(before, after, [], scope).preserved.copper, false);
  added.net = 'OUT';
  after.copper[0].startX = Number(after.copper[0].startX) + 1;
  assert.equal(verifyPreservation(before, after, [], scope).preserved.copper, false);
  after.copper[0] = { ...before.copper[0], id: 'new-id' };
  assert.equal(verifyPreservation(before, after, [], scope).preserved.copper, false);
});

test('真实改版工程在重开后保留 21 段铜线，新 BOM 及 RC 指标可离线复核', () => {
  const beforeParts = JSON.parse(read('rc-revised/schematic-before.json'));
  const afterParts = JSON.parse(read('rc-revised/schematic-after.json'));
  assert.equal(verifySchematicRevision(beforeParts, afterParts, request).status, 'pass');
  const before = JSON.parse(read('rc-revised/pcb-before.json'));
  const after = JSON.parse(read('rc-revised/pcb/pcb-after.json'));
  const retained = verifyPreservation(before, after, ['R1']);
  assert.equal(retained.status, 'pass');
  assert.equal(retained.copperCount, 21);
  assert.deepEqual(retained.recreatedComponents.map(part => part.ref), ['R1']);
  assert.equal(verifyPreservation(before, after).status, 'fail');
  const routed = JSON.parse(read('rc-revised/pcb/result.json'));
  assert.equal(verifyRouting(read('rc-revised/schematic.net'), routed.reopenedInspection).status, 'pass');
  const catalog = JSON.parse(read('rc-revised/catalog.json')).parts;
  const revisedPlan = revisionPlan(baseline, request);
  const revisedSpecs = revisedPlan.components.map(part => {
    const device = catalog[part.lcsc].device;
    return { ref: part.ref, lcsc: part.lcsc, value: device.otherProperty.Value ?? '', tolerance: device.otherProperty.Tolerance ?? '',
      manufacturerPart: device.otherProperty['Manufacturer Part'], footprint: device.footprint.name };
  });
  const metric = rcMetrics(read('rc-revised/schematic.net'), read('rc-revised/pcb/bom.tsv'), revisedSpecs, request.rcLowPass!);
  assert.equal(metric.status, 'calculated');
  if (metric.status === 'calculated') assert.ok(Math.abs(metric.nominalHz - 79.57747154594766) < 1e-6);
});

test('真实测试点改版保留 21 段旧铜线，仅在 OUT 增加 5 段', () => {
  const plan = parseCircuit(JSON.parse(read('rc-test-point/circuit.json')));
  const before = JSON.parse(read('rc-test-point/pcb-before.json'));
  const after = JSON.parse(read('rc-test-point/pcb/pcb-after.json'));
  const reopened = JSON.parse(read('rc-test-point/pcb/result.json')).reopenedInspection;
  const schematic = read('rc-test-point/schematic.net');
  assert.equal(verifySchematic(plan, schematic).status, 'pass');
  assert.ok(plan.nets.find(net => net.name === 'OUT')?.pins.includes('TP1.1'));
  assert.equal(verifyRouting(schematic, reopened).status, 'pass');
  const preserved = verifyPreservation(before, after, [], { ref: 'TP1', nets: ['OUT'] });
  assert.equal(preserved.status, 'pass');
  assert.equal(before.copper.length, 21);
  assert.equal(preserved.addedCopper?.length, 5);
  assert.equal(readBom(read('rc-test-point/pcb/bom.tsv')).get('TP1')?.supplierPart, 'C238128');
});
