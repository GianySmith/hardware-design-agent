import { crc32, inflateRawSync } from 'node:zlib';

type DrillRequirements = { platedPads: boolean; unplatedPads: boolean; vias: boolean };
type Entry = { name: string; size: number; payload: Buffer };
type DrilledPad = { plated?: boolean };

// EasyEDA's single-board export is a ZIP32 archive. Only CAM entries need decoding.
function readCamEntries(zip: Buffer) {
  const invalid = () => Error('Gerber ZIP 目录不完整或使用了不支持的归档格式');
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65557) &&
      !(zip.readUInt32LE(end) === 0x06054b50 && end + 22 + zip.readUInt16LE(end + 20) === zip.length)) end--;
  if (end < Math.max(0, zip.length - 65557) || zip.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = zip.readUInt16LE(end + 10), start = zip.readUInt32LE(end + 16);
  if (!count || count === 65535 || count !== zip.readUInt16LE(end + 8) ||
      start + zip.readUInt32LE(end + 12) !== end) throw invalid();

  const entries: Entry[] = [];
  let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || zip.readUInt32LE(offset) !== 0x02014b50) throw invalid();
    const nameEnd = offset + 46 + zip.readUInt16LE(offset + 28);
    const next = nameEnd + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    if (next > end) throw invalid();
    const nameBytes = zip.subarray(offset + 46, nameEnd);
    const name = nameBytes.toString('utf8');
    if (/\.(GTL|GBL|GKO|DRL)$/i.test(name)) {
      const flags = zip.readUInt16LE(offset + 8), method = zip.readUInt16LE(offset + 10);
      const checksum = zip.readUInt32LE(offset + 16), compressed = zip.readUInt32LE(offset + 20);
      const size = zip.readUInt32LE(offset + 24), header = zip.readUInt32LE(offset + 42);
      if (/[\\/]/.test(name) || (flags & 1) !== 0 || header + 30 > start || zip.readUInt32LE(header) !== 0x04034b50 ||
          zip.readUInt16LE(header + 6) !== flags || zip.readUInt16LE(header + 8) !== method ||
          ![0, 8].includes(method) || size > 16 * 1024 * 1024) throw invalid();
      const localNameEnd = header + 30 + zip.readUInt16LE(header + 26);
      const dataStart = localNameEnd + zip.readUInt16LE(header + 28);
      if (dataStart + compressed > start || !nameBytes.equals(zip.subarray(header + 30, localNameEnd))) throw invalid();
      const data = zip.subarray(dataStart, dataStart + compressed);
      const payload = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
      if (payload.length !== size || crc32(payload) !== checksum) throw Error('Gerber ZIP 文件校验失败 ' + name);
      entries.push({ name, size, payload });
    }
    offset = next;
  }
  if (offset !== end || new Set(entries.map(entry => entry.name.toUpperCase())).size !== entries.length) throw invalid();
  return entries;
}

export function verifyManufacturing(zip: Buffer, expected: DrillRequirements & { bottomCopper: boolean }) {
  const entries = readCamEntries(zip);
  const issues: string[] = [];
  for (const extension of ['GTL', ...(expected.bottomCopper ? ['GBL'] : []), 'GKO']) {
    if (!entries.some(entry => entry.name.toUpperCase().endsWith('.' + extension))) issues.push('缺少 .' + extension);
  }
  const drillPatterns = [
    [expected.platedPads, /^Drill_PTH_(?!.*_Via\.DRL$).*\.DRL$/i, '金属化焊盘钻孔'],
    [expected.unplatedPads, /^Drill_NPTH_.*\.DRL$/i, '非金属化焊盘钻孔'],
    [expected.vias, /^Drill_PTH_.*_Via\.DRL$/i, '过孔钻孔'],
  ] as const;
  for (const [required, pattern, label] of drillPatterns) {
    if (required && !entries.some(entry => pattern.test(entry.name))) issues.push('缺少' + label);
  }
  for (const { name, payload } of entries) {
    const content = payload.toString('ascii').trim();
    const drill = /\.DRL$/i.test(name);
    const valid = drill
      ? /^M48\r?$/m.test(content) && /^X-?\d+(?:\.\d+)?Y-?\d+/m.test(content) && /\r?\nM30$/.test(content)
      : /%FS/.test(content) && /M02\*$/.test(content) && (/\.GBL$/i.test(name) && !expected.bottomCopper || /D0[13]\*/.test(content));
    if (!valid) issues.push('文件内容不完整 ' + name);
  }
  return { status: issues.length ? 'fail' : 'pass', expected, issues,
    files: entries.map(({ name, size }) => ({ name, bytes: size })) };
}

// EasyEDA stores each placed component's pad geometry in its referenced footprint.
export function pcbDrillRequirements(source: string, vias: boolean): DrillRequirements {
  let section: { docType: string; uuid: string } | undefined;
  const footprints = new Map<string, Map<string, DrilledPad>>();
  const deviceFootprints = new Map<string, string>();
  const components = new Map<string, string>();
  const boardPads = new Map<string, DrilledPad>();
  for (const line of source.split(/\r?\n/)) {
    const separator = line.indexOf('||');
    if (separator < 0) continue;
    const { type, id } = JSON.parse(line.slice(0, separator));
    if (!['DOCHEAD', 'META', 'COMPONENT', 'PAD'].includes(type)) continue;
    const payload = line.slice(separator + 2).replace(/\|$/, '');
    const data = payload ? JSON.parse(payload) : null;
    if (type === 'DOCHEAD') {
      section = data;
      if (data?.docType === 'FOOTPRINT') footprints.set(data.uuid, new Map());
    } else if (type === 'META' && section?.docType === 'DEVICE' && typeof data?.attributes?.Footprint === 'string') {
      deviceFootprints.set(section.uuid, data.attributes.Footprint);
    } else if (type === 'COMPONENT' && section?.docType === 'PCB') {
      if (!data) {
        components.delete(id);
        continue;
      }
      const device = JSON.parse(data.attrs?.DeviceName ?? '{}').uuid;
      if (typeof device !== 'string' || !device) throw Error('PCB 器件缺少可核对的封装标识');
      components.set(id, device);
    } else if (type === 'PAD') {
      const pads = section?.docType === 'PCB' ? boardPads : section?.docType === 'FOOTPRINT' ? footprints.get(section.uuid) : undefined;
      if (data?.hole) pads?.set(id, { plated: data.plated });
      else pads?.delete(id);
    }
  }
  if (!components.size) throw Error('PCB 文件没有已放置器件，无法核对制造钻孔');
  const pads = [...new Set(components.values())].flatMap(device => {
    const pads = footprints.get(deviceFootprints.get(device) ?? '');
    if (!pads) throw Error('PCB 器件缺少可读的封装钻孔记录 ' + device);
    return [...pads.values()];
  });
  pads.push(...boardPads.values());
  return { vias, platedPads: pads.some(pad => pad.plated !== false), unplatedPads: pads.some(pad => pad.plated === false) };
}
