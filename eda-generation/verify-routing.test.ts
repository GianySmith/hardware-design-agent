import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRouting, verifyRoutingWidths } from './verify-routing.ts';
import type { Inspection } from './verify-routing.ts';

const netlist = 'PROTEL NETLIST 2.0\n(\nVCC\nP1-1\nC1-1\n)\n';
const inspection: Inspection = {
  copper: [{ id: 'track1', net: 'VCC', layer: 1 }], viaCount: 0,
  ratlines: { items: [], total: 0, hasMore: false },
  drc: { state: 'passed', totalCount: 0, failedItems: 0, violations: [] },
  netlist,
};

test('任务结束仍有飞线或没有铜线时不能通过', () => {
  assert.equal(verifyRouting(netlist, inspection).status, 'pass');
  assert.equal(verifyRouting(netlist, { ...inspection, copper: [] }).status, 'fail');
  assert.equal(verifyRouting(netlist, { ...inspection, ratlines: { items: ['r1'], total: 1, hasMore: false } }).status, 'fail');
  assert.equal(verifyRouting(netlist, { ...inspection, ratlines: { items: [], total: 0, hasMore: true } }).status, 'fail');
});

test('连通不代表网络正确，DRC 检查不完整时不能通过', () => {
  assert.equal(verifyRouting(netlist, { ...inspection, netlist: netlist.replace('C1-1', 'C1-2') }).status, 'fail');
  assert.equal(verifyRouting(netlist, { ...inspection, drc: { ...inspection.drc, failedItems: 1 } }).status, 'fail');
  assert.equal(verifyRouting(netlist, { ...inspection, drc: { ...inspection.drc, state: 'incomplete' } }).status, 'fail');
});

test('指定线宽须由重开后的各段铜线证明', () => {
  const nets = [{ name: 'VCC', pins: ['P1.1', 'C1.1'], traceWidthMil: 12 }];
  const track = { id: 'p', net: 'VCC', layer: 1, width: 12 };
  assert.equal(verifyRoutingWidths(nets, [track]).status, 'pass');
  assert.equal(verifyRoutingWidths(nets, [track, { ...track, id: 'q', width: 6 }]).status, 'fail');
  assert.equal(verifyRoutingWidths(nets, [{ ...track, width: undefined }]).status, 'fail');
  assert.equal(verifyRoutingWidths(nets, []).status, 'fail');
  const neckdownAllowed = [{ ...nets[0], minTraceWidthMil: 6 }];
  assert.equal(verifyRoutingWidths(neckdownAllowed, [track, { ...track, id: 'q', width: 6 }]).status, 'pass');
  assert.equal(verifyRoutingWidths(neckdownAllowed, [track, { ...track, id: 'q', width: 5 }]).status, 'fail');
  assert.equal(verifyRoutingWidths(neckdownAllowed, [{ ...track, width: NaN }]).status, 'fail');
});
