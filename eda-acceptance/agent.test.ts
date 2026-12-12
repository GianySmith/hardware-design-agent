import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { configureModel, modelJsonText, planRequirements } from './agent.ts';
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

test('模型请求分开工具与 JSON 模式，只给已知服务及型号传递思考选项', async t => {
  const requests: { address: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, 'fetch', async (address: URL, options: RequestInit) => {
    requests.push({ address: address.href, body: JSON.parse(String(options.body)) });
    return Response.json({ model: 'publisher-model-id', system_fingerprint: 'fp-test',
      choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  });
  const messages = [{ role: 'user' as const, content: '输出 JSON' }];
  const tools = [{ type: 'function', function: { name: 'lookup', description: '', parameters: {} } }];
  const deepSeek = configureModel({ DEEPSEEK_API_KEY: 'test-key' }, {
    onResponse: data => assert.equal(data.systemFingerprint, 'fp-test'),
  });
  await deepSeek.complete(messages, tools);
  await deepSeek.complete(messages, []);
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  assert.equal('response_format' in requests[0].body, false);
  assert.deepEqual(requests[0].body.tools, tools);
  assert.deepEqual(requests[1].body.response_format, { type: 'json_object' });
  assert.equal('tools' in requests[1].body, false);

  const custom = async (address: string, model: string) => {
    await configureModel({ EDA_AGENT_BASE_URL: address, EDA_AGENT_MODEL: model, EDA_AGENT_API_KEY: 'test-key' })
      .complete(messages, tools);
    const request = requests.at(-1)!;
    assert.equal('response_format' in request.body, false);
    return request;
  };
  const qwen = await custom('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', 'qwen3.5-plus');
  assert.equal(qwen.body.enable_thinking, false);
  assert.equal(qwen.address, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  const glm = await custom('https://open.bigmodel.cn/api/paas/v4', 'glm-4.5-air');
  assert.deepEqual(glm.body.thinking, { type: 'disabled' });
  const unknown = await custom('https://example.com/v1', 'qwen3.5-plus');
  assert.equal('thinking' in unknown.body || 'enable_thinking' in unknown.body, false);
});

test('支持可配置超时与完整 JSON 围栏，保留夹杂说明的回复供本地校验拒绝', async t => {
  assert.throws(() => configureModel({ DEEPSEEK_API_KEY: 'test-key', EDA_AGENT_TIMEOUT_MS: '0' }), /正整数/);
  t.mock.method(globalThis, 'fetch', async (_url: URL, options: RequestInit) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    options.signal!.throwIfAborted();
    return Response.json({});
  });
  const { complete } = configureModel({ DEEPSEEK_API_KEY: 'test-key', EDA_AGENT_TIMEOUT_MS: '1' });
  await assert.rejects(complete([], []), /0\.001 秒内未返回完整响应/);
  const json = '```JSON\r\n{"questions":[]}\r\n```';
  assert.deepEqual(JSON.parse(modelJsonText(json)), { questions: [] });
  assert.throws(() => JSON.parse(modelJsonText('说明\n' + json)), SyntaxError);
});
