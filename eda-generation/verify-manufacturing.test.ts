import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pcbDrillRequirements, verifyManufacturing } from './verify-manufacturing.ts';

const fixture = (folder: string, name: string) => readFileSync(new URL(`./examples/${folder}/${name}`, import.meta.url));

test('嘉立创新建 RC、已换料 RC 和 555 制造包符合已放置封装与过孔的要求', () => {
  for (const { folder, archive, vias } of [
    { folder: 'rc-generated', archive: 'gerber.zip', vias: false },
    { folder: 'rc-revised', archive: 'pcb/gerber.zip', vias: false },
    { folder: '555-breathing-layout-verified/pcb', archive: 'gerber.zip', vias: true },
    { folder: '555-incremental-verified/r7/pcb', archive: 'gerber.zip', vias: true },
    { folder: '555-incremental-verified/testpoint/pcb', archive: 'gerber.zip', vias: true },
  ]) {
    const drill = pcbDrillRequirements(fixture(folder, 'project/pcb/PCB1.epcb2').toString('utf8'), vias);
    assert.deepEqual(drill, { platedPads: true, unplatedPads: false, vias });
    const verified = verifyManufacturing(fixture(folder, archive), { ...drill, bottomCopper: true });
    assert.deepEqual(verified.issues, []);
    assert.equal(verified.status, 'pass');
  }
});

test('还有焊盘钻孔文件时，仍能发现过孔钻孔丢失', () => {
  const original = fixture('555-breathing-layout-verified/pcb', 'gerber.zip');
  const zip = Buffer.from(original);
  const name = 'Drill_PTH_Through_Via.DRL';
  const local = zip.indexOf(name), central = zip.indexOf(name, local + name.length);
  assert.ok(local !== -1 && central > local);
  for (const offset of [local, central]) zip.write('BAK', offset + name.length - 3, 'ascii');
  const expected = { bottomCopper: true, platedPads: true, unplatedPads: false, vias: true };
  assert.deepEqual(verifyManufacturing(zip, expected).issues, ['缺少过孔钻孔']);
  assert.throws(() => verifyManufacturing(original.subarray(0, -1), expected), /ZIP/);
});
