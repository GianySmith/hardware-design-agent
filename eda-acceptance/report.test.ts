import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readDesign } from './exports.ts';
import { evaluateRequirements, parseRequirements } from './requirements.ts';
import { renderMarkdown } from './report.ts';

const samples = new URL('../eda-cli-validation/', import.meta.url);
const load = (name: string) => readDesign(new URL(name, samples));
const catalog = JSON.parse(readFileSync(new URL('catalog-mismatch/catalog.json', samples), 'utf8'));
const context = { baseline: 'old.eprj3', revision: 'new.eprj3', requirement: '按改版单验收', model: 'test' };

test('中文报告区分图纸值、BOM 显示值和独立料号规格', () => {
  const baseline = load('renumber/baseline');
  const revision = load('catalog-mismatch/revised');
  const plan = parseRequirements('{"checks":[{"type":"set_value","designator":"C2","expected":"100nF"}],"questions":[]}', baseline);
  const text = renderMarkdown({ ...context, report: evaluateRequirements(baseline, revision, plan, catalog) });
  assert.match(text, /验收结论：失败/);
  assert.match(text, /原理图标称容值 \| 100nF \| 100nF \| 通过/);
  assert.match(text, /C169112，实际规格 10nF \| 失败/);
  assert.match(text, /BOM 显示的标称容值为 \*\*100nF\*\*/);
  assert.ok(text.includes('https://item.szlcsc.com/180497.html'));
});

test('接反报告按两版实际位号列出证据，只重排时报告通过', () => {
  const baseline = load('i2c/baseline');
  const plan = parseRequirements('{"checks":[{"type":"keep_connectivity","networks":["SDA","SCL"]},{"type":"allow_renumber"}],"questions":[]}', baseline);
  const markdown = (name: string) => renderMarkdown({ ...context,
    report: evaluateRequirements(baseline, load(`i2c/${name}`), plan, []) });
  const swapped = markdown('swapped');
  assert.match(swapped, /\| P2-1 \| P102-1 \| SDA \| SCL \|/);
  assert.match(swapped, /\| P2-2 \| P102-2 \| SCL \| SDA \|/);
  assert.match(swapped, /SDA：P101-1、P102-2/);
  const renumbered = markdown('renumbered');
  assert.match(renumbered, /验收结论：通过/);
  assert.match(renumbered, /\| P2 \| P102 \|/);
  assert.doesNotMatch(renumbered, /基准引脚 \| 新版引脚/);
});

test('待确认报告保留问题，并对来自模型的 Markdown 和 HTML 字符转义', () => {
  const baseline = load('i2c/baseline');
  const plan = { checks: [], questions: ['请说明 | <b>位号</b>'] };
  const text = renderMarkdown({ ...context, report: evaluateRequirements(baseline, baseline, plan, []) });
  assert.match(text, /验收结论：待确认/);
  assert.ok(text.includes('请说明 \\| &lt;b&gt;位号&lt;/b&gt;'));
  assert.doesNotMatch(text, /## 检查结果/);
});
