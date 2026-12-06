import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planGeneration } from './generation-planner.ts';
import type { LibraryTools } from './generation-planner.ts';

const plan = JSON.parse(readFileSync(new URL('./examples/rc-filter.json', import.meta.url), 'utf8'));
const library: LibraryTools = {
  async lookup(lcsc) {
    return { lcsc, name: 'Test device', properties: { 'Supplier Part': lcsc },
      pins: ['1', '2'].map(pinNumber => ({ pinNumber, pinName: pinNumber, x: 0, y: 0 })) };
  },
  async search() { return []; },
};

test('模型使用库查询后输出电路定义，保存全部工具调用证据', async () => {
  let turn = 0;
  const result = await planGeneration(plan.requirement, library, async () => {
    if (!turn++) return { role: 'assistant', content: null,
      tool_calls: ['C49661', 'C176465', 'C168753'].map(lcsc => ({ type: 'function', id: lcsc,
        function: { name: 'lookup_part', arguments: JSON.stringify({ lcsc }) } })) };
    return { role: 'assistant', content: JSON.stringify(plan) };
  });
  assert.equal(result.status, 'pending_review');
  assert.equal(result.parts.length, 3);
  assert.equal(result.messages.filter(message => message.role === 'tool').length, 3);
});

test('没有查询实际器件时不能提交计划', async () => {
  let turn = 0;
  const result = await planGeneration(plan.requirement, library, async messages => {
    if (!turn++) return { role: 'assistant', content: JSON.stringify(plan) };
    assert.match(messages.at(-1)?.content ?? '', /器件尚未通过工具核对/);
    return { role: 'assistant', content: '{"questions":["请确认目标器件"]}' };
  });
  assert.equal(result.status, 'indeterminate');
  assert.equal(result.plan, null);
});

test('器件已查询，但编造引脚仍需修正后才能生成', async () => {
  let turn = 0;
  const incorrect = structuredClone(plan);
  incorrect.nets[1].pins[0] = 'R1.9';
  const result = await planGeneration(plan.requirement, library, async messages => {
    if (!turn++) return { role: 'assistant', content: null,
      tool_calls: ['C49661', 'C176465', 'C168753'].map(lcsc => ({ type: 'function', id: lcsc,
        function: { name: 'lookup_part', arguments: JSON.stringify({ lcsc }) } })) };
    if (turn++ === 2) return { role: 'assistant', content: JSON.stringify(incorrect) };
    assert.match(messages.at(-1)?.content ?? '', /漏了引脚连接|真实器件没有此引脚/);
    return { role: 'assistant', content: '{"questions":["请确认 R1 引脚"]}' };
  });
  assert.equal(result.status, 'indeterminate');
  assert.equal(result.plan, null);
});
