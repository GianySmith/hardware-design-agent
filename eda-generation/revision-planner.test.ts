import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, cpSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseCircuit } from './circuit.ts';
import { parseDesignExports } from '../eda-acceptance/exports.ts';
import { checkRevisionSources, planRevision } from './revision-planner.ts';
import { baselineFingerprint, makeRevisionReview } from './revision-review.ts';
import type { RevisionProposal } from './revision-planner.ts';
import type { LibraryTools, PartInfo } from './generation-planner.ts';
import type { ToolCall } from '../eda-acceptance/agent.ts';

const example = fileURLToPath(new URL('./examples/rc-generated/', import.meta.url));
const read = (path: string) => readFileSync(new URL('./examples/' + path, import.meta.url), 'utf8');
const circuit = parseCircuit(JSON.parse(read('rc-generated/circuit.json')));
const raw = JSON.parse(read('rc-revised/exports-before.json'));
const generated = JSON.parse(read('rc-generated/result.json'));
const design = parseDesignExports({ ...raw, snapshot: { page: { id: generated.target.pageId },
  parts: generated.geometry.map((item: any) => ({ designator: item.ref, primitiveId: item.part.primitiveId,
    uniqueId: item.part.properties['Unique ID'], schematicValue: item.part.properties.Value })) } });
const request = JSON.parse(read('rc-revision.json'));
const requirement = request.requirement;
const proposal: RevisionProposal = { request, sources: [requirement], questions: [] };

test('改版引用仅折叠空白和全半角标点，禁止漏句或变更数值与否定条件', () => {
  const original = 'R7  换为 47 kΩ，禁止重布旧线。保留板框！';
  const valid = ['R7\t换为 47 kΩ,禁止重布旧线.', '保留板框!'];
  assert.deepEqual(checkRevisionSources(original, valid), valid);
  assert.throws(() => checkRevisionSources(original, valid.slice(0, 1)), /漏掉完整需求句子/);
  assert.throws(() => checkRevisionSources(original, [valid[0].replace('禁止', '允许'), valid[1]]), /逐字原文引用/);
  assert.throws(() => checkRevisionSources(original, [valid[0].replace('47', '４７'), valid[1]]), /逐字原文引用/);
});
const actual = JSON.parse(read('rc-revised/catalog.json')).parts.C58594.device;
const part: PartInfo = { lcsc: 'C58594', name: actual.name, properties: actual.otherProperty,
  footprint: actual.footprint, pins: ['1', '2'].map(pinNumber => ({ pinNumber, pinName: pinNumber, x: 0, y: 0 })) };
const library: LibraryTools = { async lookup() { return part; }, async search() { return []; } };
const call = (id: string, name: string, args: unknown): ToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const calls = [call('base', 'get_baseline', {}), call('old', 'get_component', { ref: 'R1' }), call('new', 'lookup_part', { lcsc: 'C58594' })];

test('改版 Agent 查询真实工程和替代料后停在待核对，不给验收结论', async () => {
  let turn = 0;
  const result = await planRevision(requirement, circuit, design, library, async messages => {
    assert.ok(messages.some(message => /json/i.test(message.content ?? '')), 'JSON 模式提示须明确包含 JSON');
    if (!turn++) return { role: 'assistant', content: null, tool_calls: calls };
    assert.equal(messages.filter(message => message.role === 'tool').length, 3);
    return { role: 'assistant', content: JSON.stringify(proposal) };
  });
  assert.equal(result.status, 'pending_review');
  assert.deepEqual(result.proposal?.request.replacements, request.replacements);
  assert.equal(result.parts[0].properties.Value, '20kΩ');
});

test('跳过工程查询、未查替代料或编造规格均不能产生可执行改版', async () => {
  for (const mode of ['no_queries', 'no_new_part', 'false_value', 'wrong_footprint']) {
    let turn = 0;
    const altered = structuredClone(proposal);
    if (mode === 'false_value') altered.request.replacements[0].expectedValue = '100kΩ';
    const result = await planRevision(requirement, circuit, design,
      mode === 'wrong_footprint' ? { ...library, async lookup() { return { ...part, footprint: { ...part.footprint!, name: 'Different package' } }; } } : library,
      async messages => {
        if (mode !== 'no_queries' && !turn++) return { role: 'assistant', content: null,
          tool_calls: mode === 'no_new_part' ? calls.slice(0, 2) : calls };
        if (messages.at(-1)?.role === 'user' && (messages.at(-1)?.content ?? '').startsWith('本地校验失败'))
          return { role: 'assistant', content: '{"questions":["请核对实际物料或基准器件"]}' };
        return { role: 'assistant', content: JSON.stringify(altered) };
      });
    assert.equal(result.status, 'indeterminate', mode); assert.equal(result.proposal, null, mode);
  }
});

test('新增器件规划使用实际网络和器件库引脚，拒绝遗漏引脚或编造网络', async () => {
  const additionRequest = JSON.parse(read('rc-add-test-point.json'));
  const lcsc = additionRequest.addition.lcsc;
  const additionPart = { ...part, lcsc, properties: { ...part.properties, 'Supplier Part': lcsc }, pins: part.pins.slice(0, 1) };
  for (const mode of ['pass', 'unknown-net', 'missing-pin']) {
    const proposed = structuredClone(additionRequest);
    if (mode === 'unknown-net') proposed.addition.connections[0].net = 'UNKNOWN';
    let turn = 0;
    const result = await planRevision(proposed.requirement, circuit, design,
      { ...library, async lookup() { return mode === 'missing-pin' ? { ...additionPart, pins: part.pins } : additionPart; } },
      async messages => {
        if (!turn++) return { role: 'assistant', content: null, tool_calls: [calls[0], call('addition', 'lookup_part', { lcsc })] };
        if (messages.at(-1)?.role === 'user') return { role: 'assistant', content: '{"questions":["请核对网络或引脚"]}' };
        return { role: 'assistant', content: JSON.stringify({ request: proposed, sources: [proposed.requirement], questions: [] }) };
      });
    assert.equal(result.status, mode === 'pass' ? 'pending_review' : 'indeterminate', mode);
  }
});

test('漏掉带否定条件的完整原句须修正；超范围需求明确返回问题', async () => {
  let turn = 0;
  const result = await planRevision(requirement, circuit, design, library, async messages => {
    if (!turn++) return { role: 'assistant', content: null, tool_calls: calls };
    if (turn++ === 2) return { role: 'assistant', content: JSON.stringify({ ...proposal, sources: [requirement.split('。')[0] + '。'] }) };
    assert.match(messages.at(-1)?.content ?? '', /漏掉完整需求句子/);
    return { role: 'assistant', content: '{"questions":["请核对保持不变的约束"]}' };
  });
  assert.equal(result.proposal, null);
  const unsupported = await planRevision(read('unsupported-revision.txt'), circuit, design, library,
    async () => ({ role: 'assistant', content: '{"questions":["本版不能移动连接器、重布线或验证100MHz信号完整性"]}' }));
  assert.equal(unsupported.status, 'indeterminate'); assert.equal(unsupported.proposal, null);
});

test('确认绑定工程文件和完整请求，未确认或内容变化时不启动工程执行', () => {
  const stage = mkdtempSync(join(tmpdir(), 'eda-revision-review-'));
  try {
    const source = join(stage, 'source'), folder = join(stage, 'plan'), output = join(stage, 'output');
    cpSync(example, source, { recursive: true }); mkdirSync(folder);
    const fingerprint = baselineFingerprint(source);
    const review = makeRevisionReview(fingerprint.digest, requirement, proposal, circuit);
    writeFileSync(join(folder, 'review.json'), JSON.stringify(review));
    const cli = fileURLToPath(new URL('./revision-apply-cli.ts', import.meta.url));
    const pending = spawnSync(process.execPath, [cli, source, folder, output], { encoding: 'utf8', windowsHide: true });
    assert.equal(pending.status, 3, pending.stderr); assert.equal(existsSync(output), false);
    const requestFile = join(folder, 'request.json'); writeFileSync(requestFile, JSON.stringify(request));
    const mismatchOutput = join(stage, 'bound-mismatch');
    const mismatch = spawnSync(process.execPath, [fileURLToPath(new URL('./revise-cli.ts', import.meta.url)), source, requestFile,
      mismatchOutput, '--baseline-digest', '0'.repeat(64)], { encoding: 'utf8', windowsHide: true });
    assert.equal(mismatch.status, 2, mismatch.stderr);
    assert.match(JSON.parse(readFileSync(join(mismatchOutput, 'result.json'), 'utf8')).error, /执行副本与已确认的基准工程不符/);
    const moved = structuredClone(proposal); moved.request.replacements[0].expectedValue = '100kΩ';
    assert.notEqual(makeRevisionReview(fingerprint.digest, requirement, moved, circuit).digest, review.digest);
    const pcb = join(source, 'project', 'pcb', 'PCB1.epcb2');
    writeFileSync(pcb, readFileSync(pcb, 'utf8') + '\n');
    assert.notEqual(baselineFingerprint(source).digest, fingerprint.digest);
    const stale = spawnSync(process.execPath, [cli, source, folder, output, '--confirm', review.digest], { encoding: 'utf8', windowsHide: true });
    assert.equal(stale.status, 1); assert.match(stale.stderr, /基准工程或改版计划已变化/); assert.equal(existsSync(output), false);
  } finally {
    assert.equal(dirname(resolve(stage)), resolve(tmpdir()));
    rmSync(stage, { recursive: true });
  }
});

test('保存的真实模型对话可重放：换料计划待核对，超范围需求无执行请求', async () => {
  for (const name of ['rc-revision-agent/planning', 'unsupported-revision-agent']) {
    const saved = JSON.parse(read(name + '/planning-record.json'));
    const replies = saved.messages.filter((message: any) => message.role === 'assistant');
    let index = 0;
    const replayed = await planRevision(saved.requirement, circuit, design, library, async () => {
      assert.ok(index < replies.length, '真实对话重放不应需要编造额外回复');
      return replies[index++];
    });
    assert.equal(replayed.status, saved.status);
    assert.deepEqual(replayed.proposal, saved.proposal);
    if (name.startsWith('unsupported')) {
      assert.equal(replayed.proposal, null);
      assert.equal(existsSync(new URL('./examples/' + name + '/review.json', import.meta.url)), false);
    }
  }
});
