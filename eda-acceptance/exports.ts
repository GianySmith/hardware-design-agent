import { readFileSync } from 'node:fs';

export type Part = {
  designator: string;
  primitiveId: string;
  uniqueId: string | null;
  schematicValue?: string | null;
};

export type Material = {
  supplier: string;
  supplierPart: string;
  manufacturerPart: string;
  footprint: string;
  displayedValue: string;
};

export type Network = { name: string; members: string[] };

export type Design = {
  pageId: string;
  parts: Part[];
  materials: Map<string, Material>;
  nets: Network[];
};

export type DesignExports = { snapshot: unknown; bom: string; netlist: string };

export function readBom(text: string) {
  const [header, ...rows] = text.replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '')
    .split(/\r?\n/).map(line => line.split('\t'));
  const columns = ['Designator', 'Supplier', 'Supplier Part', 'Manufacturer Part', 'Footprint', 'Value'];
  const indices = columns.map(column => header.indexOf(column));
  if (indices.some(index => index < 0)) throw new Error('BOM 缺少必需的 Tab 分隔字段');

  const materials = new Map<string, Material>();
  for (const row of rows) {
    if (row.length !== header.length) throw new Error('BOM 行与表头的列数不一致');
    const [references, supplier, supplierPart, manufacturerPart, footprint, displayedValue] =
      indices.map(index => row[index].trim());
    for (const ref of references.split(',').map(value => value.trim())) {
      if (!ref || materials.has(ref)) throw new Error(`BOM 位号缺失或重复：${ref}`);
      materials.set(ref, { supplier, supplierPart, manufacturerPart, footprint, displayedValue });
    }
  }
  return materials;
}

export function compareBom(expected: ReadonlyMap<string, Material>, actual: ReadonlyMap<string, Material>) {
  const fields: (keyof Material)[] = ['supplier', 'supplierPart', 'manufacturerPart', 'footprint', 'displayedValue'];
  const differences = [...new Set([...expected.keys(), ...actual.keys()])].sort().flatMap(ref => {
    const before = expected.get(ref), after = actual.get(ref);
    return before && after && fields.every(field => before[field] === after[field]) ? []
      : [{ ref, expected: before ?? null, actual: after ?? null }];
  });
  return { status: differences.length ? 'fail' : 'pass', differences };
}

export function readNetlist(text: string) {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (header.trim() !== 'PROTEL NETLIST 2.0') throw new Error('需要 Protel2 网表');

  const nets: Network[] = [];
  const seenEndpoints = new Set<string>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line === '[') {
      while (++index < lines.length && lines[index].trim() !== ']') continue;
      if (index === lines.length) throw new Error('网表器件块缺少结束标记');
      continue;
    }
    if (line !== '(') continue;

    const name = lines[++index]?.trim();
    if (!name || name === ')') throw new Error('网表缺少网络名称');
    const members: string[] = [];
    while (++index < lines.length && lines[index].trim() !== ')') {
      const endpoint = lines[index].trim().split(/\s+/, 1)[0];
      if (!/^\S+-\S+$/.test(endpoint) || seenEndpoints.has(endpoint)) {
        throw new Error(`网表引脚缺失或重复：${endpoint}`);
      }
      members.push(endpoint);
      seenEndpoints.add(endpoint);
    }
    if (index === lines.length || !members.length) throw new Error(`网络没有完整的引脚记录：${name}`);
    nets.push({ name, members });
  }
  if (!nets.length) throw new Error('网表没有可比较的网络');
  return nets;
}

export function readDesign(prefix: URL): Design {
  const file = (suffix: string) => new URL(prefix.href + suffix);
  return parseDesignExports({
    snapshot: JSON.parse(readFileSync(file('-components.json'), 'utf8')),
    bom: readFileSync(file('-bom.tsv'), 'utf8'),
    netlist: readFileSync(file('-netlist.net'), 'utf8'),
  });
}

export function parseDesignExports({ snapshot, bom, netlist }: DesignExports): Design {
  if (!snapshot || typeof snapshot !== 'object' || !('page' in snapshot) || !('parts' in snapshot) ||
      !snapshot.page || typeof snapshot.page !== 'object' || !('id' in snapshot.page) ||
      typeof snapshot.page.id !== 'string' || !snapshot.page.id || !Array.isArray(snapshot.parts) || !snapshot.parts.length) {
    throw new Error('器件快照缺少图页 ID 或器件');
  }
  if (snapshot.parts.some((part: Part) => typeof part?.designator !== 'string' || !part.designator ||
      typeof part.primitiveId !== 'string' || !part.primitiveId)) {
    throw new Error('器件快照缺少位号或图元 ID');
  }
  return {
    pageId: snapshot.page.id,
    parts: snapshot.parts,
    materials: readBom(bom),
    nets: readNetlist(netlist),
  };
}
