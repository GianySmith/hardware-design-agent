import { readNetlist } from '../eda-acceptance/exports.ts';
import type { CircuitPlan } from './circuit.ts';

export type Inspection = {
  copper: { id: string; net: string; layer: number; width?: number }[];
  viaCount: number;
  ratlines: { items: unknown[]; hasMore: boolean; total?: number };
  drc: { state: string; totalCount: number; failedItems: number; violations: unknown[] };
  netlist: string;
};

export function verifyRouting(schematic: string, inspection: Inspection) {
  const signatures = (text: string) => readNetlist(text).map(net =>
    JSON.stringify({ name: net.name, members: [...net.members].sort() })).sort();
  const expected = signatures(schematic);
  const actual = signatures(inspection.netlist);
  const sameNetlist = JSON.stringify(expected) === JSON.stringify(actual);
  const fullyConnected = inspection.ratlines.items.length === 0 &&
    inspection.ratlines.hasMore === false && inspection.ratlines.total === 0;
  const drcPassed = inspection.drc.state === 'passed' && inspection.drc.totalCount === 0 &&
    inspection.drc.failedItems === 0 && inspection.drc.violations.length === 0;
  const hasCopper = inspection.copper.some(line => line.layer === 1 || line.layer === 2);
  return { status: sameNetlist && fullyConnected && drcPassed && hasCopper ? 'pass' : 'fail',
    sameNetlist, fullyConnected, drcPassed, hasCopper, networkCount: expected.length };
}

export function verifyRoutingWidths(nets: CircuitPlan['nets'], copper: Inspection['copper']) {
  const checks = nets.filter(net => net.traceWidthMil !== undefined).map(net => {
    const tracks = copper.filter(track => track.net === net.name);
    const target = net.traceWidthMil!;
    const minimum = net.minTraceWidthMil ?? target;
    const mismatches = tracks.filter(({ width }) => typeof width !== 'number' || !Number.isFinite(width) ||
      width < minimum - 0.01 || width > target + 0.01);
    return { net: net.name, expectedMil: net.traceWidthMil, tracks: tracks.length,
      ...(net.minTraceWidthMil !== undefined ? { minimumMil: minimum } : {}), mismatches,
      passed: tracks.length > 0 && !mismatches.length };
  });
  return { status: checks.every(check => check.passed) ? 'pass' : 'fail', checks };
}
