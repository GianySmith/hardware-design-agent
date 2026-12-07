import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CircuitPlan } from './circuit.ts';
import { parseRevision } from './revision.ts';
import { checkRevisionSources } from './revision-planner.ts';
import type { RevisionProposal } from './revision-planner.ts';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, canonical(item)]));
  return value;
}
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export function baselineFingerprint(source: string, circuitContents?: Buffer) {
  const files: [string, string][] = [['circuit.json', hash(circuitContents ?? readFileSync(join(source, 'circuit.json')))]];
  function scan(folder: string, prefix: string) {
    if (lstatSync(folder).isSymbolicLink()) throw Error('基准工程包含链接，无法绑定确认');
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name), relative = prefix + '/' + name, info = lstatSync(path);
      if (info.isSymbolicLink()) throw Error('基准工程包含链接，无法绑定确认');
      if (info.isDirectory()) scan(path, relative);
      else if (info.isFile()) files.push([relative, hash(readFileSync(path))]);
      else throw Error('基准工程包含非普通文件');
    }
  }
  scan(join(source, 'project'), 'project');
  if (files.length < 3) throw Error('基准工程文件不完整');
  return { digest: hash(JSON.stringify(files)), files };
}

export type RevisionReview = { version: 1; baselineDigest: string; requirement: string; proposal: RevisionProposal; digest: string };

export function makeRevisionReview(baselineDigest: string, requirement: string, input: RevisionProposal, circuit: CircuitPlan): RevisionReview {
  if (!/^[a-f0-9]{64}$/.test(baselineDigest)) throw Error('基准工程摘要无效');
  if (!input || Object.keys(input).some(key => !['request', 'sources', 'questions'].includes(key)) ||
      !Array.isArray(input.questions) || input.questions.length) throw Error('存在未处理问题或无效改版计划');
  const request = parseRevision(input.request, circuit);
  if (request.requirement !== requirement) throw Error('核对原文与请求不同');
  const sources = checkRevisionSources(requirement, input.sources);
  const value = { version: 1 as const, baselineDigest, requirement, proposal: { request, sources, questions: [] } };
  return { ...value, digest: hash(JSON.stringify(canonical(value))) };
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_{}\[\]|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

export function renderRevisionReview(review: RevisionReview, circuit: CircuitPlan, currentValues: Map<string, string>) {
  const { replacements, addition, rcLowPass } = review.proposal.request;
  const lines = ['# 增量改版计划', '', '**待核对，尚未修改工程**', '', escape(review.requirement), '',
    ...(replacements.length ? ['| 位号 | 基准料号 | 当前值 | 新料号 | 新值 |', '| --- | --- | --- | --- | --- |',
      ...replacements.map(change => `| ${escape(change.ref)} | ${circuit.components.find(part => part.ref === change.ref)!.lcsc} | ${escape(currentValues.get(change.ref) ?? '未知')} | ${change.lcsc} | ${escape(change.expectedValue)} |`), ''] : []),
    ...(addition ? ['## 新增器件', '',
      `${addition.ref} 使用 ${addition.lcsc}。原理图坐标 (${addition.schematic.x}, ${addition.schematic.y})，旋转 ${addition.schematic.rotation}°。PCB 顶层坐标 (${addition.pcb.xMm}, ${addition.pcb.yMm}) mm，旋转 ${addition.pcb.rotation}°。`, '',
      ...addition.connections.map(({ pin, net }) => `- ${addition.ref}.${escape(pin)} 接到 ${escape(net)}。允许在该网络新增铜线。`), ''] : []),
    '锁定原有网络端点、原理图位置、PCB 布局、板框与已有铜线。同步后核对真实物料、引脚、ERC、DRC 和关闭重开的结果。', '',
    ...(rcLowPass ? ['按理想空载模型计算 RC 截止频率，并记录计算假设。', ''] : []),
    '逐字原文引用：', '', ...review.proposal.sources.map(source => '- ' + escape(source)), '',
    '请核对目标、否定条件和所有约束。原文引用用于定位，语义仍需人工核对。', '',
    '本计划绑定基准工程全部文件与当前请求；两者变化后须重新规划和核对。', '',
    '确认摘要：`' + review.digest + '`。'];
  return lines.join('\n') + '\n';
}
