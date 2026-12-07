import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCircuit, verifyNoConnect, verifySchematic } from './circuit.ts';

const source = JSON.parse(readFileSync(new URL('./examples/rc-filter.json', import.meta.url), 'utf8'));

test('电路定义拒绝多网络复用同一引脚、重复位号、越界锚点和未支持约束', () => {
  assert.equal(parseCircuit(source).nets.length, 3);
  const duplicatePin = structuredClone(source);
  duplicatePin.nets[1].pins.push('J1.1');
  assert.throws(() => parseCircuit(duplicatePin), /只属于一个网络/);
  const duplicateReference = structuredClone(source);
  duplicateReference.components[1].ref = 'J1';
  assert.throws(() => parseCircuit(duplicateReference), /重复/);
  const outOfBoard = structuredClone(source);
  outOfBoard.components[0].pcb.xMm = 31;
  assert.throws(() => parseCircuit(outOfBoard), /越过板框/);
  assert.throws(() => parseCircuit({ ...source, maxCurrent: '2A' }), /未支持的字段/);
});

test('原理图验证按真实引脚与网络验收，端点错误和漏网络均失败', () => {
  const plan = parseCircuit(source);
  const netlist = 'PROTEL NETLIST 2.0\n' + plan.nets.map(net =>
    '(\n' + net.name + '\n' + net.pins.map(pin => pin.replace('.', '-')).join('\n') + '\n)\n').join('');
  assert.equal(verifySchematic(plan, netlist).status, 'pass');
  assert.equal(verifySchematic(plan, netlist.replace('R1-2', 'R1-3')).status, 'fail');
  assert.equal(verifySchematic(plan, netlist.replace(/\(\nIN[\s\S]*?\)\n/, '')).status, 'fail');
});

test('非连接引脚须独立标明，漏标、错标和同时接网均失败', () => {
  const plan = parseCircuit({ ...source, noConnect: ['J1.3', 'J1.4'] });
  assert.equal(verifyNoConnect(plan, ['J1.4', 'J1.3']).status, 'pass');
  assert.equal(verifyNoConnect(plan, ['J1.3']).status, 'fail');
  assert.equal(verifyNoConnect(plan, ['J1.4', 'J2.3']).status, 'fail');
  assert.throws(() => parseCircuit({ ...source, noConnect: ['J1.1'] }), /同时接网/);
  assert.throws(() => parseCircuit({ ...source, noConnect: ['J1.3', 'J1.3'] }), /重复/);
});
