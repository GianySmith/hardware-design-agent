import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compareBom, readBom } from '../../eda-acceptance/exports.ts';
import { parseCircuit, verifyNoConnect, verifySchematic } from '../circuit.ts';
import { breathingMetrics } from './breathing-metrics.ts';
import { verifyRouting, verifyRoutingWidths } from '../verify-routing.ts';

const folder = process.argv[2];
if (!folder) throw Error('请提供 555 练习生成目录');
const run = resolve(folder);
const fixture = parseCircuit(JSON.parse(readFileSync(new URL('./555-breathing.json', import.meta.url), 'utf8')));
const result = JSON.parse(readFileSync(join(run, 'result.json'), 'utf8'));
const schematic = readFileSync(join(run, 'schematic.net'), 'utf8');
const bomText = readFileSync(join(run, 'bom.tsv'), 'utf8');
const pcbFolder = join(run, result.routingFolder ?? 'pcb');
const pcb = JSON.parse(readFileSync(join(pcbFolder, 'result.json'), 'utf8'));
const pcbBom = readFileSync(join(pcbFolder, 'bom.tsv'), 'utf8');
const material = readBom(bomText);
const circuit = verifySchematic(fixture, schematic);
const bom = compareBom(material, readBom(pcbBom));
const actualPartsMatch = material.size === fixture.components.length && fixture.components.every(part => material.get(part.ref)?.supplierPart === part.lcsc);
const noConnect = verifyNoConnect(fixture, result.noConnectVerification?.observed ?? []);
const pcbRouting = verifyRouting(schematic, pcb.reopenedInspection);
const widths = verifyRoutingWidths(fixture.nets, pcb.reopenedInspection.copper);
const functional = breathingMetrics(pcb.reopenedInspection.netlist, pcbBom);
const engineeringChecks = {
  generated: result.status === 'pass' && pcb.status === 'pass',
  erc: result.erc?.errors === 0 && result.erc?.warnings === 0 && result.erc?.unknown === 0,
  schematic: circuit.status === 'pass',
  bom: bom.status === 'pass' && actualPartsMatch,
  noConnect: noConnect.status === 'pass',
  routing: pcbRouting.status === 'pass' && widths.status === 'pass',
  board: pcb.outlineVerified === true && pcb.placementVerified === true,
};
const designStatus = Object.values(engineeringChecks).every(Boolean) ? 'pass' : 'fail';
console.log(JSON.stringify({ ...functional, designStatus, engineeringChecks }, null, 2));
if (designStatus !== 'pass' || functional.status !== 'calculated') process.exitCode = 2;
