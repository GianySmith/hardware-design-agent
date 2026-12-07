import type { CircuitPlan } from './circuit.ts';

type Primitive = { id: string; [key: string]: unknown };
export type PcbSnapshot = {
  components: { id: string; uid: string; ref: string; x: number; y: number; rotation: number; layer: number }[];
  copper: Primitive[];
  vias: Primitive[];
  outlines: Primitive[];
};

// Executed only inside the EDA editor. Full geometry, including IDs, is retained.
export const pcbSnapshotCode = `
  const parts=await eda.pcb_PrimitiveComponent.getAll();
  const lines=await eda.pcb_PrimitiveLine.getAll();
  const vias=await eda.pcb_PrimitiveVia.getAll();
  const polygons=await eda.pcb_PrimitivePolyline.getAll();
  return {
    components:parts.map(p=>({id:p.getState_PrimitiveId(),uid:p.getState_UniqueId(),ref:p.getState_Designator(),
      x:p.getState_X(),y:p.getState_Y(),rotation:p.getState_Rotation(),layer:p.getState_Layer()})),
    copper:lines.filter(p=>[1,2].includes(p.getState_Layer())).map(p=>({id:p.getState_PrimitiveId(),
      net:p.getState_Net(),layer:p.getState_Layer(),startX:p.getState_StartX(),startY:p.getState_StartY(),
      endX:p.getState_EndX(),endY:p.getState_EndY(),width:p.getState_LineWidth(),locked:p.getState_PrimitiveLock()})),
    vias:vias.map(p=>({id:p.getState_PrimitiveId(),net:p.getState_Net(),x:p.getState_X(),y:p.getState_Y(),
      diameter:p.getState_Diameter(),hole:p.getState_HoleDiameter(),type:p.getState_ViaType(),
      blindRule:p.getState_DesignRuleBlindViaName(),mask:p.getState_SolderMaskExpansion(),locked:p.getState_PrimitiveLock()})),
    outlines:polygons.filter(p=>p.getState_Layer()===11).map(p=>({id:p.getState_PrimitiveId(),
      polygon:p.getState_Polygon().getSource(),width:p.getState_LineWidth(),locked:p.getState_PrimitiveLock()}))
  };
`;

function canonical(value: unknown): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw Error('PCB 快照包含无效数值');
    return Math.round(value * 1e6) / 1e6;
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

function signature(items: Primitive[]) {
  if (items.some(item => !item.id) || new Set(items.map(item => item.id)).size !== items.length)
    throw Error('PCB 快照图元 ID 缺失或重复');
  return JSON.stringify(canonical([...items].sort((a, b) => a.id.localeCompare(b.id))));
}

export type PcbAddition = { ref: string; nets: string[] };

export function verifyPreservation(before: PcbSnapshot, after: PcbSnapshot, allowedReplacementRefs: string[] = [], addition?: PcbAddition) {
  // importChanges can recreate only the replaced PCB component's primitive ID.
  // A verified, unique schematic Unique ID is required to retain its identity.
  signature(before.components); signature(after.components);
  const recreatedComponents: { ref: string; uid: string; beforeId: string; afterId: string }[] = [];
  const normalized = after.components.map(current => {
    const old = before.components.find(part => part.ref === current.ref);
    const uniqueUid = (parts: typeof before.components, uid: string) => !!uid && parts.filter(part => part.uid === uid).length === 1;
    if (old && current.id !== old.id && allowedReplacementRefs.includes(current.ref) && current.uid === old.uid &&
        uniqueUid(before.components, old.uid) && uniqueUid(after.components, current.uid)) {
      recreatedComponents.push({ ref: current.ref, uid: current.uid, beforeId: old.id, afterId: current.id });
      return { ...current, id: old.id };
    }
    return current;
  });
  const newParts = addition ? normalized.filter(part => part.ref === addition.ref) : [];
  const unchanged = normalized.filter(part => !newParts.includes(part));
  function checkRouting(key: 'copper' | 'vias') {
    const afterSignature = signature(after[key]);
    if (!addition) return { preserved: signature(before[key]) === afterSignature, added: [] };
    const ids = new Set(before[key].map(item => item.id));
    const added = after[key].filter(item => !ids.has(item.id));
    return { preserved: signature(before[key]) === signature(after[key].filter(item => ids.has(item.id))) &&
      added.every(item => typeof item.net === 'string' && addition.nets.includes(item.net)), added };
  }
  const copper = checkRouting('copper'), vias = checkRouting('vias');
  const preserved = { components: signature(before.components) === signature(unchanged) &&
      (!addition || newParts.length === 1 && !!newParts[0].uid && !before.components.some(part => part.uid === newParts[0].uid)),
    copper: copper.preserved, vias: vias.preserved, outlines: signature(before.outlines) === signature(after.outlines) };
  const sufficientEvidence = before.components.length > 0 && before.copper.length > 0 && before.outlines.length > 0;
  return { status: sufficientEvidence && Object.values(preserved).every(Boolean) ? 'pass' : 'fail',
    sufficientEvidence, preserved, recreatedComponents, copperCount: after.copper.length, viaCount: after.vias.length,
    ...(addition ? { addedComponent: newParts[0], addedCopper: copper.added, addedVias: vias.added } : {}) };
}

export function verifyLockedPlacement(plan: CircuitPlan, snapshot: PcbSnapshot) {
  const close = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) < 1e-4;
  return snapshot.components.length === plan.components.length &&
    new Set(snapshot.components.map(part => part.ref)).size === snapshot.components.length &&
    plan.components.every(expected => {
      const actual = snapshot.components.find(part => part.ref === expected.ref);
      return actual && actual.layer === 1 && close(actual.x, expected.pcb.xMm / 0.0254) &&
        close(actual.y, -expected.pcb.yMm / 0.0254) && close(actual.rotation, expected.pcb.rotation);
    });
}
