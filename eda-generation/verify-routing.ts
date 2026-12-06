import { readNetlist } from '../eda-acceptance/exports.ts';

export type Inspection = {
  copper: { id: string; net: string; layer: number }[];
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
