import assert from 'node:assert/strict';
import { readNetlist } from '../eda-acceptance/exports.ts';

export type CircuitPlan = {
  name: string;
  requirement: string;
  board: { widthMm: number; heightMm: number; layers: 2 };
  components: {
    ref: string; lcsc: string;
    schematic: { x: number; y: number; rotation: number };
    pcb: { xMm: number; yMm: number; rotation: number };
  }[];
  nets: { name: string; pins: string[]; traceWidthMil?: number; minTraceWidthMil?: number }[];
  noConnect?: string[];
  questions: string[];
};

export function describeTraceWidth(net: CircuitPlan['nets'][number]) {
  const target = net.traceWidthMil ?? 10;
  return net.minTraceWidthMil === undefined ? `${target} mil` : `${target} mil，允许缩至 ${net.minTraceWidthMil} mil`;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function number(value: unknown, minimum: number, maximum: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function keys(value: Record<string, unknown>, allowed: string[]) {
  assert.ok(Object.keys(value).every(key => allowed.includes(key)), '电路定义包含未支持的字段，请写入 questions 供确认');
}

export function parseCircuit(value: unknown): CircuitPlan {
  assert.ok(record(value), '电路定义须为 JSON 对象');
  keys(value, ['name', 'requirement', 'board', 'components', 'nets', 'noConnect', 'questions']);
  assert.ok(typeof value.name === 'string' && /^[a-z][a-z0-9-]{0,60}$/.test(value.name), '工程名须使用小写字母、数字和中划线');
  assert.ok(typeof value.requirement === 'string' && value.requirement.trim() && value.requirement.length <= 8000, '须保留原始需求');
  assert.ok(record(value.board) && number(value.board.widthMm, 10, 200) &&
    number(value.board.heightMm, 10, 200) && value.board.layers === 2, '首版支持 10–200 mm 的双层矩形板');
  keys(value.board, ['widthMm', 'heightMm', 'layers']);
  assert.ok(Array.isArray(value.questions) && value.questions.every(question => typeof question === 'string' && question.trim()),
    'questions 应为待确认问题列表');
  assert.ok(Array.isArray(value.components) && value.components.length > 0 && value.components.length <= 80,
    '须提供 1–80 个器件');
  const refs = new Set<string>();
  for (const component of value.components) {
    assert.ok(record(component) && typeof component.ref === 'string' && /^[A-Z]+[0-9]+$/.test(component.ref) &&
      !refs.has(component.ref), '器件位号无效或重复');
    keys(component, ['ref', 'lcsc', 'schematic', 'pcb']);
    assert.ok(typeof component.lcsc === 'string' && /^C[0-9]+$/.test(component.lcsc), '每个器件须指定精确立创 C 编号');
    const sch = component.schematic;
    const pcb = component.pcb;
    assert.ok(record(sch) && number(sch.x, 0, 2000) && number(sch.y, 0, 2000) &&
      [0, 90, 180, 270].includes(sch.rotation as number), '原理图位置或旋转角无效');
    assert.ok(record(pcb) && number(pcb.xMm, 0, value.board.widthMm as number) &&
      number(pcb.yMm, 0, value.board.heightMm as number) && [0, 90, 180, 270].includes(pcb.rotation as number),
      'PCB 器件锚点越过板框或旋转角无效');
    keys(sch, ['x', 'y', 'rotation']);
    keys(pcb, ['xMm', 'yMm', 'rotation']);
    refs.add(component.ref);
  }
  assert.ok(Array.isArray(value.nets) && value.nets.length > 0 && value.nets.length <= 160, '须提供网络定义');
  const names = new Set<string>();
  const endpoints = new Set<string>();
  for (const net of value.nets) {
    assert.ok(record(net) && typeof net.name === 'string' && /^[A-Za-z0-9_+.-]+$/.test(net.name) &&
      !names.has(net.name), '网络名无效或重复');
    keys(net, ['name', 'pins', 'traceWidthMil', 'minTraceWidthMil']);
    if ('traceWidthMil' in net) assert.ok(number(net.traceWidthMil, 6, 30), '指定的走线线宽须为 6–30 mil');
    if ('minTraceWidthMil' in net) {
      assert.ok(typeof net.traceWidthMil === 'number' && number(net.minTraceWidthMil, 5, net.traceWidthMil),
        '允许缩颈时须同时给出目标线宽和不低于 5 mil 的最小线宽');
    }
    assert.ok(Array.isArray(net.pins) && net.pins.length >= 2, '每个网络至少有两个端点');
    for (const pin of net.pins) {
      assert.ok(typeof pin === 'string' && /^[A-Z]+[0-9]+\.[A-Za-z0-9_+-]+$/.test(pin) &&
        refs.has(pin.split('.')[0]) && !endpoints.has(pin), '引脚须关联已定义器件，且只属于一个网络');
      endpoints.add(pin);
    }
    names.add(net.name);
  }
  if ('noConnect' in value) {
    assert.ok(Array.isArray(value.noConnect), '非连接标记须为引脚列表');
    for (const pin of value.noConnect) {
      assert.ok(typeof pin === 'string' && /^[A-Z]+[0-9]+\.[A-Za-z0-9_+-]+$/.test(pin) &&
        refs.has(pin.split('.')[0]) && !endpoints.has(pin), '非连接引脚须存在且不得重复或同时接网');
      endpoints.add(pin);
    }
  }
  return value as CircuitPlan;
}

export function verifySchematic(plan: CircuitPlan, netlist: string) {
  const expected = plan.nets.map(net => JSON.stringify({ name: net.name, members: net.pins.map(pin => pin.replace('.', '-')).sort() })).sort();
  const actual = readNetlist(netlist).map(net => JSON.stringify({ name: net.name, members: net.members.sort() })).sort();
  return { status: JSON.stringify(expected) === JSON.stringify(actual) ? 'pass' : 'fail',
    expectedNetworks: plan.nets.length, actualNetworks: actual.length };
}

export const readNoConnectCode = `
  const endpoints=[];
  for(const part of await eda.sch_PrimitiveComponent.getAll()){
    const ref=part.getState_Designator();
    if(!ref)continue;
    const pins=await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(part.getState_PrimitiveId());
    if(!Array.isArray(pins))throw Error('未能读取画布引脚 '+ref);
    for(const pin of pins)if(pin.getState_NoConnected())endpoints.push(ref+'.'+pin.getState_PinNumber());
  }
  return endpoints;
`;

export function verifyNoConnect(plan: CircuitPlan, actual: string[]) {
  const expected = [...(plan.noConnect ?? [])].sort();
  const observed = [...actual].sort();
  return { status: JSON.stringify(expected) === JSON.stringify(observed) ? 'pass' : 'fail', expected, observed };
}
