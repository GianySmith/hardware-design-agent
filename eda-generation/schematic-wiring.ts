import type { CircuitPlan } from './circuit.ts';

type Segment = [number, number, number, number];
export type SchematicGeometry = {
  ref: string;
  part: { primitiveId: string };
  pins: { pinId: string; pinNumber: string; x: number; y: number; side: string }[];
};
type WiringSnapshot = {
  wires: { id: string; line: unknown }[];
  labels: { id: string; parent: string; net: string; x: number; y: number; rotation: number; visible: boolean }[];
};

export const readSchematicWiringCode = `
  const wires=await eda.sch_PrimitiveWire.getAll();
  const attributes=await eda.sch_PrimitiveAttribute.getAll();
  const wireIds=new Set(wires.map(wire=>wire.getState_PrimitiveId()));
  return {
    wires:wires.map(wire=>({id:wire.getState_PrimitiveId(),line:wire.getState_Line()})),
    labels:attributes.filter(attr=>attr.getState_Key()==='Name'&&wireIds.has(attr.getState_ParentPrimitiveId())).map(attr=>({
      id:attr.getState_PrimitiveId(),parent:attr.getState_ParentPrimitiveId(),net:attr.getState_Value(),
      x:attr.getState_X(),y:attr.getState_Y(),rotation:attr.getState_Rotation(),visible:attr.getState_ValueVisible()
    }))
  };
`;

function segmentKey(line: unknown) {
  if (!Array.isArray(line) || line.length !== 4 || !line.every(value => typeof value === 'number' && Number.isFinite(value)))
    throw Error('原理图含无法核对的导线，请检查草稿');
  const ends = [JSON.stringify(line.slice(0, 2)), JSON.stringify(line.slice(2))];
  return JSON.stringify(ends.sort());
}

export function planSchematicWiring(plan: CircuitPlan, geometry: SchematicGeometry[], existing: WiringSnapshot, resume: boolean) {
  const assigned = new Map(plan.nets.flatMap(net => net.pins.map(pin => [pin, net.name] as const)));
  const disconnected = new Set(plan.noConnect ?? []);
  const seen = new Set<string>();
  const planned = [];
  const paths = new Map<string, { endpoint: string; line: Segment }>();
  for (const { ref, pins } of geometry) {
    for (const { pinNumber, x, y, side } of pins) {
      const endpoint = `${ref}.${pinNumber}`;
      if (seen.has(endpoint)) throw Error('实际器件引脚重复 ' + endpoint);
      seen.add(endpoint);
      if (disconnected.has(endpoint)) continue;
      const net = assigned.get(endpoint);
      if (!net) throw Error('引脚未定义连接或 NC ' + endpoint);
      const labelLength = Math.max(30, Math.ceil((net.length * 5 + 14) / 10) * 10);
      const directions: Record<string, [number, number]> = { left: [-labelLength, 0], right: [30, 0], top: [0, 30], bottom: [0, -30] };
      const offset = directions[side];
      if (!offset) throw Error('未知引脚方向 ' + side);
      const line: Segment = [x, y, x + offset[0], y + offset[1]];
      planned.push({ endpoint, net, line });
      const alternatives: Segment[] = resume && side === 'left' && labelLength > 30 ? [line, [x, y, x - 30, y]] : [line];
      for (const alternative of alternatives) {
        const key = segmentKey(alternative);
        if (paths.has(key)) throw Error('多个引脚的布线位置重合 ' + endpoint);
        paths.set(key, { endpoint, line: alternative });
      }
    }
  }
  for (const endpoint of [...assigned.keys(), ...disconnected]) {
    if (!seen.has(endpoint)) throw Error('器件库中不存在引脚 ' + endpoint);
  }
  const byEndpoint = new Map<string, { id: string; line: Segment }>();
  for (const wire of existing.wires) {
    const match = paths.get(segmentKey(wire.line));
    if (!match || byEndpoint.has(match.endpoint)) throw Error('草稿含与计划不符或重复的导线 ' + wire.id);
    byEndpoint.set(match.endpoint, { id: wire.id, line: match.line });
  }
  const labels = Map.groupBy(existing.labels, label => label.parent);
  const steps = planned.flatMap(({ endpoint, net, line }) => {
    const wire = byEndpoint.get(endpoint);
    const attached = wire ? labels.get(wire.id) ?? [] : [];
    const label = attached[0];
    const [,, x, y] = wire?.line ?? line;
    if (attached.length > 1 || (label && (label.net !== net || label.x !== x || label.y !== y || label.rotation !== 0 || !label.visible)))
      throw Error('草稿网络标签与计划不符 ' + endpoint);
    return label ? [] : [{ endpoint, net, line: wire?.line ?? line, needsWire: !wire }];
  });
  return { reusedWires: existing.wires.length, reusedLabels: planned.length - steps.length, steps };
}
