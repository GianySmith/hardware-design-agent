import type { Design, Material, Network } from './exports.ts';

export type CatalogEntry = {
  supplier: string;
  supplierPart: string;
  manufacturerPart: string;
  capacitance: string;
  package?: string;
  source: string;
};

function alignDesignators(baseline: Design, revision: Design) {
  if (baseline.pageId !== revision.pageId) throw new Error('两版图页 ID 不一致，身份待确认');
  const oldParts = new Map(baseline.parts.map(part => [part.primitiveId, part]));
  const newParts = new Map(revision.parts.map(part => [part.primitiveId, part]));
  if (oldParts.size !== baseline.parts.length || newParts.size !== revision.parts.length || oldParts.size !== newParts.size) {
    throw new Error('图元新增、删除或 ID 重复，身份待确认');
  }

  const oldToNew = new Map<string, string>();
  const newToOld = new Map<string, string>();
  for (const [id, old] of oldParts) {
    const next = newParts.get(id);
    if (!next || (old.uniqueId && next.uniqueId && old.uniqueId !== next.uniqueId)) {
      throw new Error(`图元身份待确认：${old.designator}`);
    }
    if ((oldToNew.has(old.designator) && oldToNew.get(old.designator) !== next.designator) ||
        (newToOld.has(next.designator) && newToOld.get(next.designator) !== old.designator)) {
      throw new Error(`位号映射有冲突：${old.designator} → ${next.designator}`);
    }
    oldToNew.set(old.designator, next.designator);
    newToOld.set(next.designator, old.designator);
  }
  return { oldToNew, newToOld };
}

function comparableNets(nets: Network[], names: Map<string, string>) {
  const designators = Array.from(names.keys());
  return new Map(nets.map(net => {
    const pins = net.members.map(endpoint => {
      const refs = designators.filter(ref => endpoint.startsWith(ref + '-') && endpoint.length > ref.length + 1);
      if (refs.length !== 1) throw new Error(`网表引脚无法唯一关联到图元：${endpoint}`);
      const [ref] = refs;
      return names.get(ref) + endpoint.slice(ref.length);
    }).sort();
    return [JSON.stringify(pins), { name: net.name, members: pins }] as const;
  }));
}

function materialIdentity(material?: Material) {
  if (!material) return undefined;
  const { supplier, supplierPart, manufacturerPart, footprint } = material;
  return JSON.stringify([supplier, supplierPart, manufacturerPart, footprint]);
}

export function schematicValue(design: Design, reference: string) {
  const values = new Set(design.parts.filter(part => part.designator === reference).map(part => part.schematicValue));
  const [value] = values;
  return values.size === 1 && typeof value === 'string' ? value : undefined;
}

function detectPinSwaps(before: Iterable<Network>, after: Iterable<Network>, oldToNew: Map<string, string>) {
  const oldByName = Map.groupBy(before, net => net.name);
  const newByName = Map.groupBy(after, net => net.name);
  const transitions = new Map<string, { added: string; network: string }>();

  for (const [name, oldNets] of oldByName) {
    const newNets = newByName.get(name);
    if (oldNets.length !== 1 || newNets?.length !== 1) continue;
    const oldPins = new Set(oldNets[0].members);
    const newPins = new Set(newNets[0].members);
    if (oldPins.size < 2) continue;

    const removed = Array.from(oldPins).filter(pin => !newPins.has(pin));
    const added = Array.from(newPins).filter(pin => !oldPins.has(pin));
    if (removed.length === 1 && added.length === 1) transitions.set(removed[0], { added: added[0], network: name });
  }

  const swaps = [];
  for (const [first, change] of transitions) {
    const second = change.added;
    const reverse = transitions.get(second);
    if (first >= second || reverse?.added !== first) continue;
    const ref = Array.from(oldToNew).find(([old]) => first.startsWith(old + '-') && second.startsWith(old + '-'));
    if (!ref) continue;
    const [baselineDevice, revisedDevice] = ref;
    swaps.push({ baselineDevice, revisedDevice, pins: [
      { baseline: first, revised: revisedDevice + first.slice(baselineDevice.length), from: change.network, to: reverse.network },
      { baseline: second, revised: revisedDevice + second.slice(baselineDevice.length), from: reverse.network, to: change.network },
    ] });
  }
  return swaps;
}

export function compareDesigns(baseline: Design, revision: Design) {
  const { oldToNew, newToOld } = alignDesignators(baseline, revision);
  const before = comparableNets(baseline.nets, new Map(Array.from(oldToNew.keys(), ref => [ref, ref])));
  const after = comparableNets(revision.nets, newToOld);
  const connectivity = {
    removed: Array.from(before).filter(([signature]) => !after.has(signature)).map(([, net]) => net.members),
    added: Array.from(after).filter(([signature]) => !before.has(signature)).map(([, net]) => net.members),
  };
  const renumbered = [];
  const materialChanges = [];
  const valueChanges = [];
  const unrecognizedMaterials = [
    ...Array.from(baseline.materials.keys()).filter(ref => !oldToNew.has(ref)),
    ...Array.from(revision.materials.keys()).filter(ref => !newToOld.has(ref)),
  ];
  if (unrecognizedMaterials.length) throw new Error(`BOM 位号无法关联到图元：${unrecognizedMaterials.join(', ')}`);
  for (const [oldRef, newRef] of oldToNew) {
    if (oldRef !== newRef) renumbered.push({ before: oldRef, after: newRef });
    const oldMaterial = baseline.materials.get(oldRef);
    const newMaterial = revision.materials.get(newRef);
    if (materialIdentity(oldMaterial) !== materialIdentity(newMaterial)) {
      materialChanges.push({ before: oldRef, after: newRef, oldMaterial, newMaterial });
    }
    const oldSchematicValue = schematicValue(baseline, oldRef);
    const newSchematicValue = schematicValue(revision, newRef);
    const source = oldSchematicValue !== undefined && newSchematicValue !== undefined ? 'schematic' : 'bom';
    const oldValue = source === 'schematic' ? oldSchematicValue : oldMaterial?.displayedValue;
    const newValue = source === 'schematic' ? newSchematicValue : newMaterial?.displayedValue;
    if (oldValue !== undefined && newValue !== undefined &&
        (normalizeCapacitance(oldValue) ?? oldValue.trim()) !== (normalizeCapacitance(newValue) ?? newValue.trim())) {
      valueChanges.push({ before: oldRef, after: newRef, oldValue, newValue, source });
    }
  }
  const swaps = detectPinSwaps(before.values(), after.values(), oldToNew);
  return { oldToNew, renumbered, connectivity, materialChanges, valueChanges, beforeNets: before, afterNets: after, swaps };
}

// Compare the nominal capacitance exactly across equivalent decimal prefixes.
export function normalizeCapacitance(value?: string | null) {
  const match = value?.trim().match(/^(\d+)(?:\.(\d+))?\s*([pPnNuUµμm]?)[Ff]$/);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  const powers = new Map([['p', -12], ['n', -9], ['u', -6], ['µ', -6], ['μ', -6], ['m', -3], ['', 0]]);
  let coefficient = BigInt(match[1] + fraction);
  let power = powers.get(match[3].toLowerCase())! - fraction.length;
  if (coefficient === 0n) return '0';
  while (coefficient % 10n === 0n) {
    coefficient /= 10n;
    power++;
  }
  return `${coefficient}e${power}`;
}

export function checkConnectivity(comparison: ReturnType<typeof compareDesigns>, networks: 'all' | string[]) {
  const { connectivity, beforeNets, afterNets, swaps } = comparison;
  if (networks === 'all') {
    return {
      status: connectivity.removed.length || connectivity.added.length ? 'fail' : 'pass',
      networkCount: beforeNets.size,
      changes: connectivity,
      swaps,
    };
  }
  const results = networks.map(name => {
    const matches = Array.from(beforeNets).filter(([, net]) => net.name === name);
    if (matches.length !== 1) return { name, status: 'indeterminate' };
    const [signature, oldNet] = matches[0];
    const exact = afterNets.get(signature);
    const oldPins = new Set(oldNet.members);
    const observedNets = exact ? [exact] : Array.from(afterNets.values())
      .filter(net => net.members.some(pin => oldPins.has(pin)));
    return { name, status: exact ? 'pass' : 'fail', expectedPins: oldNet.members, observedNets };
  });
  const status = results.some(result => result.status === 'fail') ? 'fail'
    : results.some(result => result.status === 'indeterminate') ? 'indeterminate' : 'pass';
  return { status, networks: results, swaps: swaps.filter(swap =>
    swap.pins.some(pin => networks.includes(pin.from) || networks.includes(pin.to))) };
}

export function verdict(observed: string | undefined, expected: string | undefined) {
  if (observed === undefined || expected === undefined) return 'indeterminate';
  return observed === expected ? 'pass' : 'fail';
}

function materialEvidence(material: Material | undefined, catalog: CatalogEntry[]) {
  if (!material?.supplier || !material.supplierPart || !material.manufacturerPart) return undefined;
  const candidates = catalog.filter(entry => entry.source && entry.supplier === material.supplier &&
    entry.supplierPart === material.supplierPart && entry.manufacturerPart === material.manufacturerPart);
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function checkMaterialReplacement(
  before: Material | undefined, after: Material | undefined, expected: string | undefined, catalog: CatalogEntry[],
) {
  const oldEvidence = materialEvidence(before, catalog);
  const newEvidence = materialEvidence(after, catalog);
  const capacity = verdict(normalizeCapacitance(newEvidence?.capacitance), normalizeCapacitance(expected));
  const footprint = verdict(after?.footprint || undefined, before?.footprint || undefined);
  const physicalPackage = verdict(newEvidence?.package?.trim() || undefined, oldEvidence?.package?.trim() || undefined);
  const statuses = [capacity, footprint, physicalPackage];
  const status = statuses.includes('fail') ? 'fail' : statuses.includes('indeterminate') ? 'indeterminate' : 'pass';
  return { status, expected, before, after, oldEvidence, newEvidence, capacity, footprint, physicalPackage };
}

export function checkCapacitor(
  revision: Design, comparison: ReturnType<typeof compareDesigns>,
  requirement: { designator: string; expected: string }, catalog: CatalogEntry[],
) {
  const revisedRef = comparison.oldToNew.get(requirement.designator);
  const values = revision.parts.filter(part => part.designator === revisedRef).map(part => part.schematicValue);
  const valueKeys = new Set(values.map(normalizeCapacitance));
  const display = valueKeys.size === 1 && !valueKeys.has(undefined) ? values[0] ?? undefined : undefined;
  const material = revisedRef ? revision.materials.get(revisedRef) : undefined;
  const evidence = materialEvidence(material, catalog);
  return {
    reference: revisedRef,
    schematic: { status: verdict(normalizeCapacitance(display), normalizeCapacitance(requirement.expected)),
      expected: requirement.expected, observed: display },
    material: { status: verdict(normalizeCapacitance(evidence?.capacitance), normalizeCapacitance(display)),
      evidence, supplierPart: material?.supplierPart, bomDisplayedValue: material?.displayedValue },
  };
}
