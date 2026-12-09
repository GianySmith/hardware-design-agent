import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readBom } from '../../eda-acceptance/exports.ts';
import { parseCircuit, verifySchematic } from '../circuit.ts';
import { parseElectricalValue } from '../rc-metrics.ts';

const folder = process.argv[2];
if (!folder) throw Error('请提供 555 练习生成目录');
const run = resolve(folder);
const fixture = parseCircuit(JSON.parse(readFileSync(new URL('./555-breathing.json', import.meta.url), 'utf8')));
const result = JSON.parse(readFileSync(join(run, 'result.json'), 'utf8'));
const schematic = readFileSync(join(run, 'schematic.net'), 'utf8');
if (verifySchematic(fixture, schematic).status !== 'pass' || result.bomVerification?.status !== 'pass' ||
    result.noConnectVerification?.status !== 'pass') throw Error('网表、物料或非连接标记证据不足');

const bom = readBom(readFileSync(join(run, 'bom.tsv'), 'utf8'));
if (bom.size !== fixture.components.length || fixture.components.some(part => bom.get(part.ref)?.supplierPart !== part.lcsc))
  throw Error('实际 BOM 与本例使用的物料不同');

function value(ref: string, kind: 'R' | 'C') {
  const material = bom.get(ref);
  const numeric = material && parseElectricalValue(material.displayedValue, kind);
  if (!numeric) throw Error('无法解析实际器件规格 ' + ref);
  return numeric;
}

const rSlow = value('R6', 'R'), cSlow = value('C4', 'C');
const rCarrier = value('R7', 'R'), cCarrier = value('C7', 'C');
const rIset = value('R5', 'R'), rTimer = value('R4', 'R');
const report = {
  status: 'calculated',
  designStatus: result.status,
  breathingPeriodSeconds: 2 * Math.LN2 * rSlow * cSlow,
  pwmCarrierHz: 1 / (2 * Math.LN2 * rCarrier * cCarrier),
  programmedChargeCurrentMa: 890000 / rIset,
  nominalUsbInputLimitMa: 95,
  nominalFastChargeSafetyHours: 0.48 * rTimer / 3600,
  actualMaterial: Object.fromEntries(['R6', 'C4', 'R7', 'C7', 'U1', 'R5', 'R4'].map(ref => [ref, bom.get(ref)])),
  assumptions: [
    '振荡按 1/3 与 2/3 VDD 阈值、轨到轨输出和标称 RC 计算。',
    '实际电流由充电设定值、USB 总输入限流、系统负载和热调节共同决定。',
    '频率和充电参数为名义计算，灯效、充电曲线和温升须由样板验证。',
  ],
};
console.log(JSON.stringify(report, null, 2));
