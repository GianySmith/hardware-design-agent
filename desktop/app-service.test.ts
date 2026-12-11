import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { appAction, describeDesign, promoteDesign, describePlan, desktopPlanDigest } from './app-service.ts';
import { configureModel } from '../eda-acceptance/agent.ts';
import { runLceda } from '../eda-acceptance/lceda.ts';

function temporary<T>(work: (folder: string) => T) {
  const folder = mkdtempSync(join(tmpdir(), 'hardware-agent-app-'));
  const cleanup = () => { assert.equal(dirname(resolve(folder)), resolve(tmpdir())); rmSync(folder, { recursive: true }); };
  try {
    const value = work(folder);
    if (value instanceof Promise) return value.finally(cleanup);
    cleanup(); return value;
  } catch (error) { cleanup(); throw error; }
}

test('独立应用只保存检查通过的设计，工程变化后显示上次记录而不继续通过', () => temporary(folder => {
  const run = join(folder, 'engineering');
  cpSync(fileURLToPath(new URL('../eda-generation/examples/rc-revision-agent/execution/', import.meta.url)), run, { recursive: true });
  const design = promoteDesign(run, 'revision');
  assert.equal(describeDesign(design).status, 'pass');
  assert.ok(existsSync(join(design, 'design.json'))); assert.ok(existsSync(join(design, 'gerber.zip')));
  const pcb = join(design, 'project/pcb/PCB1.epcb2'); writeFileSync(pcb, readFileSync(pcb, 'utf8') + '\n');
  assert.equal(describeDesign(design).status, 'indeterminate'); assert.match(describeDesign(design).summary, /上次检查记录/);
  const result = JSON.parse(readFileSync(join(run, 'result.json'), 'utf8')); result.status = 'fail';
  writeFileSync(join(run, 'result.json'), JSON.stringify(result)); assert.throws(() => promoteDesign(run, 'revision'), /检查未通过/);
}));

test('桌面执行入口拒绝与已核对摘要不同的计划', () => temporary(async folder => {
  const plan = join(folder, 'plan'); mkdirSync(plan);
  writeFileSync(join(plan, 'desktop-plan.json'), JSON.stringify({ version: 1, kind: 'new', digest: 'expected' }));
  await assert.rejects(appAction({ operation: 'apply', workspace: folder, planFolder: plan, digest: 'changed' },
    { progress() {}, cancelled: () => false, cancelFile: join(folder, 'cancel') }), /计划已变化/);
  assert.equal(existsSync(join(folder, 'runs')), false);
}));

test('导出中断后可以重新保存通过检查的设计', () => temporary(folder => {
  const run = join(folder, 'engineering');
  const fixture = fileURLToPath(new URL('../eda-generation/examples/rc-revision-agent/execution/', import.meta.url));
  cpSync(fixture, run, { recursive: true });
  const missing = join(run, 'pcb', 'gerber.zip');
  rmSync(missing);
  assert.throws(() => promoteDesign(run, 'revision'), /ENOENT/);
  assert.equal(existsSync(join(run, 'design')), false);
  cpSync(join(fixture, 'pcb', 'gerber.zip'), missing);
  assert.equal(describeDesign(promoteDesign(run, 'revision')).status, 'pass');
}));

test('计划摘要同时覆盖展示的器件规格与实际电路，展示记录变化须重新核对', () => temporary(folder => {
  const plan = join(folder, 'plan');
  cpSync(fileURLToPath(new URL('../eda-generation/examples/rc-generated/planning/', import.meta.url)), plan, { recursive: true });
  cpSync(fileURLToPath(new URL('../eda-generation/examples/rc-generated/circuit.json', import.meta.url)), join(plan, 'circuit.json'));
  const digest = desktopPlanDigest(plan, 'new');
  writeFileSync(join(plan, 'desktop-plan.json'), JSON.stringify({ version: 2, kind: 'new', digest, engineDigest: '' }));
  assert.equal(describePlan(plan).parts.length, 4);
  const record = JSON.parse(readFileSync(join(plan, 'planning-record.json'), 'utf8'));
  record.parts[0].properties.Value = 'changed display'; writeFileSync(join(plan, 'planning-record.json'), JSON.stringify(record));
  assert.throws(() => describePlan(plan), /计划已经变化/);
}));

test('重开生成任务时恢复已确认的需求，绑定变化时拒绝续跑', () => temporary(async workspace => {
  const job = join(workspace, 'interrupted');
  const frozen = join(job, 'confirmed-plan');
  const run = join(job, 'engineering');
  cpSync(fileURLToPath(new URL('../eda-generation/examples/rc-generated/planning/', import.meta.url)), frozen, { recursive: true });
  cpSync(fileURLToPath(new URL('../eda-generation/examples/rc-generated/circuit.json', import.meta.url)), join(frozen, 'circuit.json'));
  const digest = desktopPlanDigest(frozen, 'new');
  writeFileSync(join(frozen, 'desktop-plan.json'), JSON.stringify({ version: 2, kind: 'new', digest, engineDigest: '' }));
  writeFileSync(join(job, 'task.json'), JSON.stringify({ version: 1, kind: 'new', digest }));
  const context = { progress() {}, cancelled: () => false, cancelFile: join(workspace, 'cancel') };
  const saved = await appAction({ operation: 'inspect-run', runFolder: run, workspace }, context);
  assert.equal(saved.status, 'recoverable');
  assert.equal(saved.runFolder, run);
  assert.equal(saved.canResume, true);
  assert.equal(saved.requirement, JSON.parse(readFileSync(join(frozen, 'circuit.json'), 'utf8')).requirement);

  const circuit = JSON.parse(readFileSync(join(frozen, 'circuit.json'), 'utf8'));
  circuit.board.widthMm += 1;
  writeFileSync(join(frozen, 'circuit.json'), JSON.stringify(circuit));
  await assert.rejects(appAction({ operation: 'resume', runFolder: run, workspace }, context), /计划已经变化/);
  assert.equal(existsSync(join(workspace, 'runs')), false);
}));

test('停止标记阻止后续模型调用及 EDA 操作，不影响已有结果文件', () => temporary(async folder => {
  const marker = join(folder, 'cancel'); writeFileSync(marker, 'cancel');
  const old = process.env.EDA_AGENT_CANCEL_FILE; process.env.EDA_AGENT_CANCEL_FILE = marker;
  try {
    assert.throws(() => runLceda('open'), /任务已停止/);
    const { complete } = configureModel({ DEEPSEEK_API_KEY: 'not-a-real-key', EDA_AGENT_CANCEL_FILE: marker } as NodeJS.ProcessEnv);
    await assert.rejects(complete([{ role: 'system', content: 'Output JSON' }], []), /任务已停止/);
  } finally { if (old === undefined) delete process.env.EDA_AGENT_CANCEL_FILE; else process.env.EDA_AGENT_CANCEL_FILE = old; }
}));

test('桌面桥接保留中文和单位字符；坏请求返回结构化错误', () => temporary(folder => {
  const bridge = fileURLToPath(new URL('./bridge.ts', import.meta.url));
  const result = spawnSync(process.execPath, [bridge], { encoding: 'utf8', input: JSON.stringify({ operation: 'example', kind: 'revision', workspace: folder }) + '\n' });
  assert.equal(result.status, 0, result.stderr);
  const event = JSON.parse(result.stdout.trim()); assert.equal(event.type, 'finished'); assert.match(event.data.requirement, /20kΩ/);
  const invalid = spawnSync(process.execPath, [bridge], { encoding: 'utf8', input: '{\n' });
  assert.equal(invalid.status, 1); assert.equal(JSON.parse(invalid.stdout.trim()).data.status, 'error');
}));
