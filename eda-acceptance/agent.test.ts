import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { configureModel, planRequirements } from './agent.ts';
import { readDesign } from './exports.ts';
import { evaluateRequirements, parseRequirements } from './requirements.ts';

const samples = new URL('../eda-cli-validation/', import.meta.url);
const baseline = readDesign(new URL('renumber/baseline', samples));
const revision = readDesign(new URL('catalog-mismatch/revised', samples));
const catalog = JSON.parse(readFileSync(new URL('catalog-mismatch/catalog.json', samples), 'utf8'));

test('需求解析经过本地查询，物料结论由本地规则产生', async () => {
  let requests = 0;
  const { plan, queried } = await planRequirements('C2 改成 100 nF，所有网络保持不变', baseline, async (messages, tools) => {
    if (++requests === 1) {
      assert.equal(tools[0].function.name, 'lookup_baseline_parts');
      return { role: 'assistant', content: null, tool_calls: [{ id: 'lookup-1', type: 'function',
        function: { name: 'lookup_baseline_parts', arguments: '{"references":["C2"]}' } }] };
    }
    const result = messages.at(-1);
    assert.equal(result?.role, 'tool');
    assert.equal(result.tool_call_id, 'lookup-1');
    assert.deepEqual(JSON.parse(result.content), [{ designator: 'C2', exists: true, interpretationHint: '10nF',
      footprint: baseline.materials.get('C2')?.footprint }]);
    return { role: 'assistant', content: JSON.stringify({ checks: [
      { type: 'set_value', designator: 'C2', expected: '100nF' },
      { type: 'keep_connectivity', networks: 'all' },
    ], questions: [] }) };
  });
  assert.deepEqual(queried, ['lookup_baseline_parts']);
  const report = evaluateRequirements(baseline, revision, plan, catalog);
  const value = report.checks.find(check => check.type === 'set_value');
  const nets = report.checks.find(check => check.type === 'keep_connectivity');
  assert.ok(value && 'schematic' in value);
  assert.equal(value.schematic.status, 'pass');
  assert.equal(value.material.status, 'fail');
  assert.equal(nets?.status, 'pass');
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.unapproved?.values, []);
});

test('模型生成不存在的目标时，请求修正并停在待确认', async () => {
  let attempts = 0;
  const { plan } = await planRequirements('改一下电容', baseline, async messages => {
    if (++attempts === 1) return { role: 'assistant', content:
      '{"checks":[{"type":"set_value","designator":"C9999","expected":"100nF"}],"questions":[]}' };
    assert.match(messages.at(-1)?.content ?? '', /本地校验/);
    return { role: 'assistant', content: '{"checks":[],"questions":["请给出电容位号和目标容值。"]}' };
  });
  assert.equal(attempts, 2);
  assert.equal(evaluateRequirements(baseline, revision, plan, catalog).status, 'indeterminate');
  assert.throws(() => parseRequirements('{"checks":[{"type":"allow_renumber","status":"pass"}],"questions":[]}', baseline));
  assert.throws(() => parseRequirements('{"checks":[{"type":"keep_connectivity","networks":["不存在的网络"]}],"questions":[]}', baseline));
});

test('指定网络的端点确实改变时判定失败', () => {
  const changed = structuredClone(revision);
  const origin = changed.nets.find(net => net.name === 'GND' && net.members.length > 1);
  const destination = changed.nets.find(net => net.name !== 'GND');
  assert.ok(origin && destination);
  destination.members.push(origin.members.pop()!);
  const plan = parseRequirements('{"checks":[{"type":"keep_connectivity","networks":["GND"]}],"questions":[]}', baseline);
  const report = evaluateRequirements(baseline, changed, plan, catalog);
  assert.equal(report.checks[0].status, 'fail');
  assert.equal(report.status, 'fail');
});

test('纯位号重排的许可不覆盖未申报的容值改动', () => {
  const plan = parseRequirements('{"checks":[{"type":"allow_renumber"}],"questions":[]}', baseline);
  const report = evaluateRequirements(baseline, revision, plan, catalog);
  assert.equal(report.status, 'fail');
  assert.deepEqual(report.unapproved?.values, [{ before: 'C2', after: 'C2', oldValue: '10nF', newValue: '100nF', source: 'bom' }]);
});

test('自定义地址不会隐式复用 DeepSeek 凭据', () => {
  assert.throws(() => configureModel({ EDA_AGENT_BASE_URL: 'https://example.com', DEEPSEEK_API_KEY: 'test-key' }),
    /同时配置/);
});
