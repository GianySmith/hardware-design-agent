import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openLceda, runLceda, waitForLcedaProject } from '../../eda-acceptance/lceda.ts';
import { exportSchematicPreviewCode } from '../../eda-generation/schematic-preview.ts';

const [run, output] = process.argv.slice(2);
if (!run || !output) throw Error('请指定已完成的回放目录以及新的预览输出目录');
const record = JSON.parse(readFileSync(join(run, 'release-replay.json'), 'utf8'));
mkdirSync(output);
for (const name of ['new', 'revision']) {
  const folder = resolve(output, name);
  cpSync(join(record.cases[name].design, 'project'), folder, { recursive: true });
  const [index, ...others] = readdirSync(folder).filter(file => file.endsWith('.eprj3'));
  assert.ok(index && !others.length);
  const path = join(folder, index);
  const [sheet, ...extra] = Object.keys(JSON.parse(readFileSync(path, 'utf8')).profile.sheets);
  assert.ok(sheet && !extra.length);
  const opened = openLceda(path);
  const invoke = (code: string) => runLceda('invoke', '--session', opened.sessionId, '--ext-uuid', 'eda', '--code', code);
  try {
    assert.equal(resolve(opened.path!), path);
    await waitForLcedaProject<{ data?: { schematic?: { page?: { uuid: string }[] } }[] }>(opened.sessionId,
      info => !!info.data?.some(item => item.schematic?.page?.some(page => page.uuid === sheet)), '等待回放工程副本加载');
    const tab = invoke(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(sheet)});`);
    assert.equal(typeof tab, 'string');
    invoke(`return await eda.dmt_EditorControl.waitForDocumentReady(${JSON.stringify(tab)});`);
    const image = invoke(exportSchematicPreviewCode) as string;
    writeFileSync(join(output, name + '.png'), Buffer.from(image, 'base64'));
    console.log(name + ' 已从对应工程导出 PNG');
  } finally {
    runLceda('session', 'close', '--session', opened.sessionId, '--destroy');
  }
}
