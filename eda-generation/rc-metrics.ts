import { readBom, readNetlist } from '../eda-acceptance/exports.ts';
import type { RevisionRequest } from './revision.ts';

export type PartSpecification = { ref: string; lcsc: string; value: string; tolerance: string; manufacturerPart: string; footprint: string };

export function parseElectricalValue(raw: string, dimension: 'R' | 'C'): number | undefined {
  const text = raw.trim().replaceAll('μ', 'u').replaceAll('µ', 'u');
  const match = dimension === 'R' ? /^(\d+(?:\.\d+)?)\s*([kM]?)(?:Ω|ohm)?$/i.exec(text)
    : /^(\d+(?:\.\d+)?)\s*([pnuUmM]?)[fF]$/.exec(text);
  if (!match) return undefined;
  const factor = dimension === 'R' ? { '': 1, k: 1e3, K: 1e3, M: 1e6 }[match[2]]
    : { '': 1, p: 1e-12, n: 1e-9, u: 1e-6, U: 1e-6, m: 1e-3, M: 1e6 }[match[2]];
  const value = Number(match[1]) * (factor ?? NaN);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function rcMetrics(netlist: string, bomText: string, specs: PartSpecification[], config: NonNullable<RevisionRequest['rcLowPass']>) {
  const bom = readBom(bomText), nets = readNetlist(netlist);
  const fail = (reason: string) => ({ status: 'indeterminate' as const, reason });
  const roles = [config.input, config.output, config.ground].map(pin => nets.find(net => net.members.includes(pin.replace('.', '-'))));
  if (roles.some(net => !net) || new Set(roles.map(net => net!.name)).size !== 3) return fail('输入、输出与地未形成三个独立网络');
  const members = roles.map(net => new Set(net!.members));
  const [input, output, ground] = members;
  const r = config.resistor, c = config.capacitor;
  if (!input.has(r + '-1') || !output.has(r + '-2') || !output.has(c + '-1') || !ground.has(c + '-2'))
    return fail('实际网表不符合本版支持的串联电阻、输出对地电容拓扑及引脚方向');
  const refs = new Set([config.input.split('.')[0], config.output.split('.')[0], config.ground.split('.')[0], r, c]);
  if (nets.length !== 3 || [...bom.keys()].some(ref => !refs.has(ref)) ||
      nets.some(net => net.members.some(pin => !refs.has(pin.slice(0, pin.lastIndexOf('-'))))))
    return fail('拓扑含额外器件或网络，不能采用本版空载 RC 模型');
  const evidence = [r, c].map((ref, index) => {
    const material = bom.get(ref), spec = specs.find(item => item.ref === ref);
    const dimension = index === 0 ? 'R' : 'C';
    const actual = material && parseElectricalValue(material.displayedValue, dimension);
    const independent = spec && parseElectricalValue(spec.value, dimension);
    return { ref, material, specification: spec, value: actual,
      consistent: !!material && !!spec && actual !== undefined && independent !== undefined &&
        Math.abs(actual - independent) <= 1e-12 * Math.max(actual, independent) &&
        material.supplier === 'LCSC' && material.supplierPart === spec.lcsc &&
        material.manufacturerPart === spec.manufacturerPart && material.footprint === spec.footprint };
  });
  if (evidence.some(item => !item.consistent)) return { ...fail('BOM 的物料、规格或封装无法与独立器件库记录核实'), evidence };
  const resistanceOhms = evidence[0].value!, capacitanceFarads = evidence[1].value!;
  const tolerance = evidence.map(item => {
    const m = /^(?:±|\+\/-)?(\d+(?:\.\d+)?)%$/.exec(item.specification!.tolerance.trim());
    const value = m ? Number(m[1]) / 100 : NaN;
    return value >= 0 && value < 1 ? value : undefined;
  });
  const nominalHz = 1 / (2 * Math.PI * resistanceOhms * capacitanceFarads);
  return { status: 'calculated' as const, resistanceOhms, capacitanceFarads, nominalHz,
    toleranceOnlyRangeHz: tolerance.every(item => item !== undefined) ? {
      minimum: nominalHz / ((1 + tolerance[0]!) * (1 + tolerance[1]!)),
      maximum: nominalHz / ((1 - tolerance[0]!) * (1 - tolerance[1]!)),
    } : null,
    assumptions: ['理想电压源，源阻抗为零', '输出空载，负载阻抗视为无穷大',
      '忽略寄生参数、温度、电压偏置及频率特性；区间仅包含器件标称公差', '计算结果未经过电路仿真或实物频响测量'], evidence };
}
