import assert from 'node:assert/strict';
import { parseCircuit } from './circuit.ts';
import type { CircuitPlan } from './circuit.ts';

export type RevisionRequest = {
  requirement: string;
  replacements: { ref: string; lcsc: string; expectedValue: string }[];
  addition?: CircuitPlan['components'][number] & { connections: { pin: string; net: string }[] };
  rcLowPass?: { resistor: string; capacitor: string; input: string; output: string; ground: string };
};

export function parseRevision(input: unknown, baseline: CircuitPlan): RevisionRequest {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input), '改版请求须为对象');
  const value = input as RevisionRequest;
  assert.ok(Object.keys(value).every(key => ['requirement', 'replacements', 'addition', 'rcLowPass'].includes(key)), '改版请求包含未支持字段');
  assert.ok(typeof value.requirement === 'string' && value.requirement.trim() && value.requirement.length <= 8000, '须保留改版原文');
  assert.ok(Array.isArray(value.replacements) && value.replacements.length <= baseline.components.length &&
    (value.replacements.length || value.addition), '须指定替换或新增的器件');
  const refs = new Set<string>();
  for (const item of value.replacements) {
    assert.ok(item && Object.keys(item).every(key => ['ref', 'lcsc', 'expectedValue'].includes(key)), '替换项包含未支持字段');
    assert.ok(baseline.components.some(part => part.ref === item.ref) && !refs.has(item.ref), '替换位号不存在或重复');
    assert.ok(/^C[0-9]+$/.test(item.lcsc) && typeof item.expectedValue === 'string' && item.expectedValue.trim(), '须指定精确料号及预期值');
    assert.ok(baseline.components.find(part => part.ref === item.ref)!.lcsc !== item.lcsc, '新旧料号相同，无需替换');
    refs.add(item.ref);
  }
  if ('addition' in value) {
    const addition = value.addition;
    assert.ok(addition && Object.keys(addition).every(key => ['ref', 'lcsc', 'schematic', 'pcb', 'connections'].includes(key)),
      '新增项包含未支持字段');
    assert.ok(Array.isArray(addition.connections) && addition.connections.length > 0, '新增项须定义引脚连接');
    for (const connection of addition.connections) {
      assert.ok(connection && Object.keys(connection).every(key => ['pin', 'net'].includes(key)) &&
        typeof connection.pin === 'string' && baseline.nets.some(net => net.name === connection.net),
        '新增引脚须指向基准工程中明确存在的网络');
    }
    revisionPlan(baseline, value);
  }
  if ('rcLowPass' in value) {
    assert.ok(value.rcLowPass && typeof value.rcLowPass === 'object' && !Array.isArray(value.rcLowPass), 'RC 指标配置须为对象');
    const config = value.rcLowPass;
    assert.ok(Object.keys(config).sort().join(',') === 'capacitor,ground,input,output,resistor', 'RC 指标配置字段不完整');
    assert.ok(['resistor', 'capacitor'].every(key => baseline.components.some(part => part.ref === config[key as 'resistor'])), 'RC 器件不存在');
    assert.ok(['input', 'output', 'ground'].every(key => baseline.nets.some(net => net.pins.includes(config[key as 'input']))), 'RC 端点不存在');
  }
  return value;
}

export function revisionPlan(baseline: CircuitPlan, request: RevisionRequest): CircuitPlan {
  const plan = structuredClone(baseline);
  plan.requirement = request.requirement;
  for (const change of request.replacements) plan.components.find(part => part.ref === change.ref)!.lcsc = change.lcsc;
  if (request.addition) {
    const { connections, ...component } = structuredClone(request.addition);
    plan.components.push(component);
    for (const { pin, net } of connections) plan.nets.find(item => item.name === net)!.pins.push(`${component.ref}.${pin}`);
  }
  return parseCircuit(plan);
}

export type SchematicPart = {
  primitiveId: string; designator: string; x: number; y: number; rotation: number;
  mirror: boolean; properties: Record<string, string>; pins: { pinNumber: string; x: number; y: number }[];
};

export function verifySchematicRevision(before: SchematicPart[], after: SchematicPart[], request: RevisionRequest) {
  const problems: string[] = [];
  if (before.length + Number(!!request.addition) !== after.length || new Set(after.map(part => part.designator)).size !== after.length)
    problems.push('器件集合与改版请求不同');
  if (request.addition) {
    const { ref, lcsc, schematic, connections } = request.addition;
    const part = after.find(part => part.designator === ref);
    if (!part?.primitiveId || part.properties['Supplier Part'] !== lcsc ||
        part.x !== schematic.x || part.y !== schematic.y || part.rotation !== schematic.rotation || part.mirror ||
        JSON.stringify(part.pins.map(pin => pin.pinNumber).sort()) !== JSON.stringify(connections.map(item => item.pin).sort()))
      problems.push(ref + ' 新增器件的物料、位置或引脚与请求不同');
  }
  const position = (part: SchematicPart) => JSON.stringify({ id: part.primitiveId, uid: part.properties['Unique ID'],
    ref: part.designator, x: part.x, y: part.y, rotation: part.rotation, mirror: part.mirror,
    pins: part.pins.map(pin => ({ number: pin.pinNumber, x: pin.x, y: pin.y })).sort((a, b) => a.number.localeCompare(b.number)) });
  for (const old of before) {
    const current = after.find(part => part.designator === old.designator);
    if (!current || position(old) !== position(current)) { problems.push(old.designator + ' 身份、位置或引脚几何改变'); continue; }
    const change = request.replacements.find(item => item.ref === old.designator);
    if (change) {
      if (current.properties['Supplier Part'] !== change.lcsc || current.properties.Value !== change.expectedValue)
        problems.push(old.designator + ' 料号或值与请求不同');
    } else if (JSON.stringify(Object.entries(old.properties).sort()) !== JSON.stringify(Object.entries(current.properties).sort()))
      problems.push(old.designator + ' 存在未授权属性变更');
  }
  return { status: problems.length ? 'fail' : 'pass', problems };
}
