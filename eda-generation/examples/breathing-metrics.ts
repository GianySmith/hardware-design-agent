import { readBom, readNetlist } from '../../eda-acceptance/exports.ts';
import { parseElectricalValue } from '../rc-metrics.ts';

const chargerSheet = 'https://www.ti.com/lit/ds/symlink/bq24074.pdf';
const timerSheet = 'https://www.ti.com/lit/ds/symlink/tlc555.pdf';
const comparatorSheet = 'https://www.ti.com/lit/ds/symlink/tlv7011.pdf';

type BreathingExpectations = {
  resistances?: Partial<Record<'R6' | 'R7' | 'R8', number>>;
  addedPins?: ReadonlyMap<string, readonly string[]>;
};

export function breathingMetrics(netlist: string, bomText: string, expected: BreathingExpectations = {}) {
  const bom = readBom(bomText);
  const byPin = new Map(readNetlist(netlist).flatMap(net => net.members.map(pin => [pin, net] as const)));
  const checks: { id: string; status: 'pass' | 'fail'; evidence: unknown }[] = [];
  const check = (id: string, valid: boolean, evidence: unknown) => {
    checks.push({ id, status: valid ? 'pass' : 'fail', evidence });
  };
  const group = (id: string, pins: string[], exact = false) => {
    const actual = byPin.get(pins[0]);
    const expectedPins = [...pins, ...(actual ? expected.addedPins?.get(actual.name) ?? [] : [])];
    const valid = !!actual && expectedPins.every(pin => byPin.get(pin) === actual) &&
      (!exact || expectedPins.length === actual.members.length);
    check(id, valid, { expectedPins, actualNet: actual?.name ?? null, actualPins: actual?.members ?? [] });
  };
  const value = (ref: string, kind: 'R' | 'C', minimum: number, maximum = minimum) => {
    const raw = bom.get(ref)?.displayedValue ?? '';
    const numeric = parseElectricalValue(raw, kind);
    check(ref + '_value', numeric !== undefined && numeric >= minimum * (1 - 1e-12) && numeric <= maximum * (1 + 1e-12),
      { raw, minimum, maximum, unit: kind === 'R' ? 'ohm' : 'F' });
    return numeric;
  };

  const expectedModels = { U1: 'BQ24074RGTR', U2: 'TLC555IDR', U3: 'TLC555IDR', U4: 'TLV7011DBVR', D1: 'KT-0603R' };
  for (const [ref, expected] of Object.entries(expectedModels)) {
    const actual = bom.get(ref)?.manufacturerPart ?? null;
    check(ref + '_model', actual === expected, { expected, actual });
  }

  group('usb_vbus_input', ['J1-A9', 'J1-B9', 'U1-13', 'C1-1', 'C10-1'], true);
  value('C1', 'C', 1e-6);
  value('C10', 'C', 1e-6);
  group('cc1_pull_down', ['J1-A5', 'R1-1'], true);
  group('cc2_pull_down', ['J1-B5', 'R2-1'], true);
  value('R1', 'R', 5100);
  value('R2', 'R', 5100);
  group('ground_usb100_charge_enable', ['J1-A12', 'J1-B12', 'J1-7', 'J1-8', 'J1-9', 'J2-2', 'R1-2', 'R2-2',
    'U1-4', 'U1-5', 'U1-6', 'U1-8', 'U1-17', 'C1-2', 'C10-2']);
  group('battery_connector_and_bypass', ['J2-1', 'U1-2', 'U1-3', 'C2-1'], true);
  group('external_battery_thermistor', ['J2-3', 'U1-1'], true);
  group('system_power_path', ['U1-10', 'U1-11', 'C3-1', 'U2-4', 'U2-8', 'U3-4', 'U3-8', 'U4-5', 'R8-1']);
  const powerPins = ['J1-A9', 'J1-A12', 'J2-1', 'J2-3', 'U1-10'];
  const powerNets = powerPins.map(pin => byPin.get(pin));
  check('separate_power_and_temperature_nets', powerNets.every(Boolean) && new Set(powerNets).size === powerPins.length,
    powerPins.map((pin, index) => ({ pin, net: powerNets[index]?.name ?? null })));
  group('charge_program_return', ['J1-A12', 'R3-2', 'R4-2', 'R5-2', 'C2-2', 'C3-2']);
  group('charge_input_current_resistor', ['U1-12', 'R3-1'], true);
  group('charge_safety_timer', ['U1-14', 'R4-1'], true);
  group('charge_fast_current_resistor', ['U1-16', 'R5-1'], true);
  check('default_charge_termination', !byPin.has('U1-15'), { pin: 'U1-15', actualNet: byPin.get('U1-15')?.name ?? null });
  value('R3', 'R', 1100, 8000);
  const rTimer = value('R4', 'R', 18000, 72000);
  const rIset = value('R5', 'R', 590, 8900);
  value('C2', 'C', 4.7e-6, 47e-6);
  value('C3', 'C', 4.7e-6, 47e-6);

  group('envelope_output', ['U2-3', 'R6-1'], true);
  group('envelope_threshold_trigger_and_comparator', ['U2-2', 'U2-6', 'R6-2', 'C4-1', 'U4-4'], true);
  group('envelope_control_bypass', ['U2-5', 'C5-1'], true);
  group('carrier_output', ['U3-3', 'R7-1'], true);
  group('carrier_threshold_trigger_and_comparator', ['U3-2', 'U3-6', 'R7-2', 'C7-1', 'U4-3'], true);
  group('carrier_control_bypass', ['U3-5', 'C8-1'], true);
  group('timer_and_comparator_return', ['J1-A12', 'U2-1', 'U3-1', 'U4-2', 'C4-2', 'C5-2', 'C7-2', 'C8-2']);
  for (const pin of ['U2-7', 'U3-7']) {
    check(pin + '_unused_discharge', !byPin.has(pin), { pin, actualNet: byPin.get(pin)?.name ?? null });
  }
  group('led_anode_series_resistor', ['R8-2', 'D1-1'], true);
  group('led_active_low_comparator_output', ['U4-1', 'D1-2'], true);
  const rSlow = value('R6', 'R', expected.resistances?.R6 ?? 220000), cSlow = value('C4', 'C', 10e-6);
  const rCarrier = value('R7', 'R', expected.resistances?.R7 ?? 33000), cCarrier = value('C7', 'C', 10e-9);
  const rLed = value('R8', 'R', expected.resistances?.R8 ?? 2200);

  const references = { charger: chargerSheet, timers: timerSheet, comparator: comparatorSheet };
  if (checks.some(item => item.status === 'fail')) return { status: 'fail' as const, checks, references };
  return {
    status: 'calculated' as const, checks, references,
    breathingPeriodSeconds: 2 * Math.LN2 * rSlow! * cSlow!,
    pwmCarrierHz: 1 / (2 * Math.LN2 * rCarrier! * cCarrier!),
    ledSeriesResistanceOhms: rLed!,
    programmedChargeCurrentMa: 890000 / rIset!,
    usb100InputLimitMa: { minimum: 90, typical: 95, maximum: 100 },
    nominalFastChargeSafetyHours: 0.48 * rTimer! / 3600,
    actualMaterial: Object.fromEntries(['R1', 'R2', 'R4', 'R5', 'R6', 'C4', 'R7', 'C7', 'R8', 'U1', 'U2', 'U3', 'U4', 'D1'].map(ref => [ref, bom.get(ref)])),
    assumptions: [
      '振荡按标称 RC、理想电源轨驱动以及 1/3 和 2/3 电源阈值计算。',
      'USB100 是输入电流限值。实际充电电流还受系统负载、电源路径和热调节影响。',
      '板端只验证 TS 到电池连接器的路径。电池包里的温感型号、接线与温度边界需实物验证。',
      '旁路电容检查使用 BOM 标称值。直流偏置后的有效容值和实际灯效未测量。',
    ],
  };
}
