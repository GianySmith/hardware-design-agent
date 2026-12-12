import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureModel } from '../eda-acceptance/agent.ts';
import { LcedaExecutableNotFound, runLceda } from '../eda-acceptance/lceda.ts';
import { windowsLcedaSuggestion } from './lceda-installation.ts';
import { revisionComparison } from './revision-comparison.ts';
import { describeTraceWidth, parseCircuit } from '../eda-generation/circuit.ts';
import { parseDesignExports } from '../eda-acceptance/exports.ts';
import { baselineFingerprint, makeRevisionReview } from '../eda-generation/revision-review.ts';
import type { RevisionRequest } from '../eda-generation/revision.ts';

export const engineRoot = fileURLToPath(new URL('../', import.meta.url));
export type AppRequest = { operation: 'check' | 'example' | 'plan' | 'apply' | 'load' | 'open' | 'resume' | 'review' | 'inspect-run';
  kind?: 'new' | 'revision'; requirement?: string; baseline?: string; workspace: string;
  planFolder?: string; digest?: string; design?: string; runFolder?: string; example?: 'normal' | 'missing' | 'unsupported' | 'test-point' };
export type AppContext = { progress(text: string): void; cancelled(): boolean; cancelFile: string };

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
export function desktopPlanDigest(folder: string, kind: 'new' | 'revision') {
  const files = ['planning-record.json', 'review.md', ...(kind === 'new' ? ['circuit.json']
    : ['review.json', 'baseline-exports.json', 'baseline-files.json'])];
  const hash = createHash('sha256');
  for (const name of files) hash.update(name + '\0').update(createHash('sha256').update(readFileSync(join(folder, name))).digest('hex'));
  return hash.digest('hex');
}

export function designFolder(input: string) {
  const folder = basename(input).toLowerCase() === 'design.json' ? dirname(resolve(input)) : resolve(input);
  parseCircuit(json(join(folder, 'circuit.json')));
  if (readdirSync(join(folder, 'project')).filter(name => name.endsWith('.eprj3')).length !== 1)
    throw Error('请选择包含完整设计记录的文件夹');
  return folder;
}

function uniqueRun(workspace: string, suffix: string) {
  const folder = join(resolve(workspace), 'runs', new Date().toISOString().replace(/[:.]/g, '-') + '-' + suffix + '-' + randomUUID().slice(0, 6));
  mkdirSync(folder, { recursive: true }); return folder;
}

function readGenerationTask(input: string) {
  const run = resolve(input);
  if (basename(run) !== 'engineering') throw Error('请选择生成任务的 task.json 记录');
  const job = dirname(run);
  const task = json(join(job, 'task.json'));
  if (task.version !== 1 || task.kind !== 'new') throw Error('此记录不是可恢复的新建任务');
  const frozen = join(job, 'confirmed-plan');
  const plan = describePlan(frozen);
  if (plan.kind !== 'new' || plan.digest !== task.digest) throw Error('已确认的设计计划发生变更，须重新核对');
  const record = join(run, 'result.json');
  const result = existsSync(record) ? json(record) : undefined;
  return { run, frozen, task, plan, result };
}

async function command(script: string, args: string[], context: AppContext) {
  if (context.cancelled()) throw Error('任务已停止');
  return await new Promise<number>((accept, reject) => {
    const child = spawn(process.execPath, [join(engineRoot, 'eda-generation', script), ...args], {
      cwd: engineRoot, windowsHide: true, env: { ...process.env, EDA_AGENT_CANCEL_FILE: context.cancelFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const lines = (chunk: string, error: boolean) => {
      let pending = (error ? stderr : stdout) + chunk;
      const complete = pending.split(/\r?\n/); pending = complete.pop()!;
      for (const line of complete) if (line.trim()) context.progress(line.slice(0, 2000));
      if (error) stderr = pending; else stdout = pending;
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => lines(chunk, false)); child.stderr.on('data', chunk => lines(chunk, true));
    child.on('error', reject);
    child.on('close', code => {
      if (stdout.trim()) context.progress(stdout.slice(0, 2000));
      if (stderr.trim()) context.progress(stderr.slice(0, 2000));
      if (code === null) reject(Error('工作进程中断，当前设计已保留')); else accept(code);
    });
  });
}

export function promoteDesign(run: string, kind: 'new' | 'revision', destination = join(run, 'design')) {
  const result = json(join(run, 'result.json'));
  const routing = join(run, kind === 'revision' ? 'pcb' : result.routingFolder ?? 'pcb');
  const pcb = json(join(routing, 'result.json'));
  if (result.status !== 'pass' || pcb.status !== 'pass') throw Error('检查未通过，不能保存为已完成设计');
  if (existsSync(destination)) throw Error('设计目录已存在，请选择新目录');
  mkdirSync(dirname(destination), { recursive: true });
  const folder = mkdtempSync(join(dirname(destination), 'design-pending-'));
  cpSync(join(routing, 'project'), join(folder, 'project'), { recursive: true });
  for (const name of ['circuit.json', 'schematic.png']) cpSync(join(run, name), join(folder, name));
  for (const name of ['pcb.png', 'bom.tsv', 'gerber.zip']) cpSync(join(routing, name), join(folder, name));
  save(join(folder, 'verification.json'), { engineResult: result, pcbResult: pcb });
  save(join(folder, 'design.json'), { version: 1, name: json(join(run, 'circuit.json')).name,
    createdAt: new Date().toISOString(), node: process.version, fingerprint: baselineFingerprint(folder).digest });
  renameSync(folder, destination);
  return destination;
}

export function describeDesign(folder: string) {
  folder = designFolder(folder);
  const record = existsSync(join(folder, 'verification.json')) ? json(join(folder, 'verification.json'))
    : { engineResult: json(join(folder, 'result.json')), pcbResult: json(join(folder, 'routing-result.json')) };
  const result = record.engineResult, pcb = record.pcbResult, circuit = parseCircuit(json(join(folder, 'circuit.json')));
  const errors = Array.isArray(result.erc) ? result.erc.filter(issue => ['error', 'fatalError'].includes(issue.type)).length : result.erc?.errors;
  const warnings = Array.isArray(result.erc) ? result.erc.filter(issue => issue.type === 'warn').length : result.erc?.warnings;
  const metric = result.metrics?.after;
  const marker = existsSync(join(folder, 'design.json')) ? json(join(folder, 'design.json')) : null;
  const unchanged = marker?.fingerprint && marker.fingerprint === baselineFingerprint(folder).digest;
  const status = !marker ? 'saved' : unchanged && result.status === 'pass' && pcb.status === 'pass' ? 'pass' : 'indeterminate';
  return { status, comparison: revisionComparison(result, pcb, status === 'pass'),
    name: circuit.name, design: folder, projectFile: join(folder, 'project', readdirSync(join(folder, 'project')).find(name => name.endsWith('.eprj3'))!),
    schematicImage: join(folder, 'schematic.png'), pcbImage: join(folder, 'pcb.png'),
    summary: [...(marker && !unchanged ? ['设计文件已变化，以下为上次检查记录，当前状态需要重新核对。'] : []),
      `${circuit.components.length} 个器件 · ${circuit.nets.length} 个网络 · ${circuit.board.widthMm} × ${circuit.board.heightMm} mm 双层板`,
      `ERC 错误 ${errors ?? '未知'}，警告 ${warnings ?? '未知'}；PCB 飞线 ${pcb.reopenedInspection?.ratlines?.total ?? '未知'}，DRC 违规 ${pcb.reopenedInspection?.drc?.totalCount ?? '未知'}`,
      `实际铜线 ${pcb.reopenedInspection?.copper?.length ?? '未知'} 段；保存后关闭重开检查 ${pcb.reopenedVerification?.status ?? '未知'}`,
      ...(pcb.manufacturing?.status === 'pass' ? [
        `Gerber 铜层和板框已核对，压缩包内有 ${pcb.manufacturing.files.filter((file: { name: string }) => /\.DRL$/i.test(file.name)).length} 个钻孔文件。`,
      ] : []),
      ...(result.resumedFrom && result.wiring ? [
        `恢复时复用 ${result.wiring.reusedWires} 段原理图导线、${result.wiring.reusedLabels} 个标签，补齐 ${result.wiring.newWires} 段导线、${result.wiring.newLabels} 个标签。`,
      ] : []),
      ...(result.request?.addition && result.pcbPreservation?.status === 'pass' ? [
        `新增 ${result.request.addition.ref}，补线 ${result.pcbPreservation.addedCopper.length} 段，原有走线与布局经过重开核对。`,
      ] : []),
      ...(metric?.status === 'calculated' ? [`理想空载 RC 截止频率 ${metric.nominalHz.toFixed(2)} Hz，计算假设见运行记录；未仿真或实测。`] : [])].join('\n') };
}

export function describePlan(folder: string) {
  const saved = json(join(folder, 'desktop-plan.json')), record = json(join(folder, 'planning-record.json'));
  if (saved.version !== 2 || !['new', 'revision'].includes(saved.kind) || record.status !== 'pending_review') throw Error('计划版本较旧或记录不完整，请重新生成计划');
  const circuit = saved.kind === 'revision' ? parseCircuit(json(join(saved.baseline, 'circuit.json'))) : parseCircuit(json(join(folder, 'circuit.json')));
  const engineDigest = saved.kind === 'new' ? '' : (() => {
    const review = json(join(folder, 'review.json'));
    return makeRevisionReview(baselineFingerprint(saved.baseline).digest, review.requirement, review.proposal, circuit).digest;
  })();
  const digest = desktopPlanDigest(folder, saved.kind);
  if (digest !== saved.digest || engineDigest !== saved.engineDigest) throw Error('工程或计划已经变化，请重新规划和核对');
  const reviewed = saved.kind === 'revision' ? json(join(folder, 'review.json')) : undefined;
  const proposal: RevisionRequest | undefined = reviewed?.proposal.request;
  const addition = proposal?.addition;
  const current = saved.kind === 'revision' ? parseDesignExports(json(join(folder, 'baseline-exports.json'))).materials : undefined;
  const parts = proposal ? proposal.replacements.map(change => ({ Reference: change.ref,
    Current: `${current!.get(change.ref)!.displayedValue} / ${current!.get(change.ref)!.supplierPart}`,
    Target: `${change.expectedValue} / ${change.lcsc}` })) : circuit.components.map(part => ({ Reference: part.ref, Current: '新建',
    Target: `${record.parts.find(item => item.lcsc === part.lcsc)?.properties.Value ?? ''} / ${part.lcsc}` }));
  if (addition) parts.push({ Reference: addition.ref, Current: '新增',
    Target: `${record.parts.find(item => item.lcsc === addition.lcsc)?.name ?? ''} / ${addition.lcsc}` });
  return { status: 'pending_review', kind: saved.kind, baseline: saved.baseline ?? '', folder: dirname(folder), planFolder: folder,
    digest, requirement: reviewed?.requirement ?? circuit.requirement, parts,
    details: proposal ? '锁定原有网络端点、原理图位置、PCB 布局、板框和已有铜线。\n' +
      (addition ? `${addition.ref} 原理图 (${addition.schematic.x}, ${addition.schematic.y}) / ${addition.schematic.rotation}°，PCB 顶层 (${addition.pcb.xMm}, ${addition.pcb.yMm}) mm / ${addition.pcb.rotation}°。\n` +
        addition.connections.map(item => `${addition.ref}.${item.pin} 接 ${item.net}，允许在该网络补线。`).join('\n') + '\n' : '') +
      (proposal.rcLowPass ? '计算理想空载 RC 截止频率，披露假设。\n' : '') + '\n原文引用：\n' + reviewed.proposal.sources.join('\n')
      : [`板框 ${circuit.board.widthMm} × ${circuit.board.heightMm} mm，双层，顶层器件。`, '',
        ...circuit.nets.map(net => `${net.name}（${describeTraceWidth(net)}） ${net.pins.join('、')}`),
        ...(circuit.noConnect?.length ? ['非连接引脚 ' + circuit.noConnect.join('、')] : [])].join('\n'),
    reviewText: readFileSync(join(folder, 'review.md'), 'utf8') };
}

export async function appAction(request: AppRequest, context: AppContext): Promise<Record<string, unknown>> {
  if (!request || typeof request.workspace !== 'string' || !request.workspace.trim()) throw Error('请选择设计保存位置');
  if (request.operation === 'check') {
    let model = false, modelError = '', eda: unknown, edaError = '';
    let edaSuggestion: string | undefined;
    try { configureModel(); model = true; } catch (error) { modelError = (error as Error).message; }
    try { eda = runLceda('doctor'); } catch (error) {
      edaError = (error as Error).message;
      if (error instanceof LcedaExecutableNotFound) edaSuggestion = windowsLcedaSuggestion();
    }
    return { status: edaError || !model ? 'indeterminate' : 'ready', node: process.version, modelConfigured: model,
      modelMessage: model ? '模型凭据已配置，首次规划时验证服务' : modelError, eda, edaSuggestion,
      edaMessage: edaSuggestion ? '发现嘉立创 EDA 客户端，可在「模型与环境」选用。' : edaError || '嘉立创 CLI 已响应' };
  }
  if (request.operation === 'example') {
    const file = request.example === 'missing' ? 'incomplete-filter.txt' : request.example === 'unsupported' ? 'unsupported-revision.txt'
      : request.kind === 'revision' ? 'rc-revision.txt' : 'rc-filter.txt';
    const examples = join(engineRoot, 'eda-generation/examples');
    const requirement = request.kind === 'revision' && request.example === 'test-point'
      ? json(join(examples, 'rc-add-test-point.json')).requirement : readFileSync(join(examples, file), 'utf8').trim();
    return { status: 'example', requirement, baseline: join(examples, 'rc-generated') };
  }
  if (request.operation === 'load' || request.operation === 'open') {
    if (!request.design) throw Error('请先选择设计');
    const described = describeDesign(request.design);
    if (request.operation === 'open') return { ...described, opened: runLceda('open', '--path', described.projectFile.replaceAll('\\', '/'), '--headless', 'false') };
    return described;
  }
  if (request.operation === 'review') {
    if (!request.planFolder) throw Error('请选择计划记录');
    return describePlan(resolve(request.planFolder));
  }
  if (request.operation === 'inspect-run') {
    if (!request.runFolder) throw Error('请先选择生成任务');
    const previous = readGenerationTask(request.runFolder);
    const design = join(previous.run, 'design');
    if (previous.result?.status === 'pass' && existsSync(join(design, 'design.json'))) return describeDesign(design);
    return { status: 'recoverable', folder: dirname(previous.run), runFolder: previous.run, canResume: true,
      requirement: previous.plan.requirement, details: previous.plan.details,
      message: previous.result?.error ?? '已读取确认记录，可以在新副本继续生成。' };
  }
  if (request.operation === 'plan') {
    if (!request.requirement?.trim() || request.requirement.length > 8000 || !['new', 'revision'].includes(request.kind ?? ''))
      throw Error('请填写 1–8000 字的设计需求');
    const baseline = request.kind === 'revision' ? designFolder(request.baseline ?? '') : undefined;
    const run = uniqueRun(request.workspace, 'plan'), folder = join(run, 'plan'), input = join(run, 'requirement.txt');
    writeFileSync(input, request.requirement.trim());
    save(join(run, 'task.json'), { version: 1, kind: request.kind, requirement: request.requirement.trim(), baseline });
    const exit = await command(request.kind === 'revision' ? 'revision-plan-cli.ts' : 'plan-cli.ts',
      [...(baseline ? [baseline] : []), input, folder], context);
    if (context.cancelled()) return { status: 'cancelled', folder: run };
    if (exit !== 3 || !existsSync(join(folder, 'planning-record.json'))) throw Error('规划未完成，查看运行记录：' + run);
    const record = json(join(folder, 'planning-record.json'));
    if (record.status !== 'pending_review') return { status: 'indeterminate', folder: run, questions: record.questions ?? ['请补充必要条件'] };
    const engineDigest = request.kind === 'revision' ? json(join(folder, 'review.json')).digest : '';
    const digest = desktopPlanDigest(folder, request.kind!);
    save(join(folder, 'desktop-plan.json'), { version: 2, kind: request.kind, baseline, digest, engineDigest });
    return describePlan(folder);
  }
  let run: string, kind: 'new' | 'revision', exit: number;
  if (request.operation === 'apply') {
    if (!request.planFolder || !request.digest) throw Error('请先核对设计计划');
    const folder = resolve(request.planFolder), saved = json(join(folder, 'desktop-plan.json'));
    if (saved.version !== 2 || !['new', 'revision'].includes(saved.kind) || saved.digest !== request.digest)
      throw Error('计划已变化，请重新规划和核对');
    kind = saved.kind;
    describePlan(folder);
    const job = uniqueRun(request.workspace, 'execute'); run = join(job, 'engineering');
    save(join(job, 'task.json'), { version: 1, kind, planFolder: folder, digest: saved.digest });
    const frozen = join(job, 'confirmed-plan'); cpSync(folder, frozen, { recursive: true });
    if (desktopPlanDigest(frozen, kind) !== saved.digest) throw Error('复制时计划发生变化，请重新核对');
    exit = await command(kind === 'new' ? 'generate-cli.ts' : 'revision-apply-cli.ts', kind === 'new'
      ? [join(frozen, 'circuit.json'), run] : [saved.baseline, frozen, run, '--confirm', saved.engineDigest], context);
  } else if (request.operation === 'resume') {
    if (!request.runFolder) throw Error('没有可继续的生成任务');
    const previous = readGenerationTask(request.runFolder);
    if (previous.result?.status === 'pass') {
      const design = join(previous.run, 'design');
      return describeDesign(existsSync(join(design, 'design.json')) ? design : promoteDesign(previous.run, 'new'));
    }
    kind = 'new';
    const job = uniqueRun(request.workspace, 'resume');
    run = join(job, 'engineering');
    const frozen = join(job, 'confirmed-plan');
    cpSync(previous.frozen, frozen, { recursive: true });
    if (desktopPlanDigest(frozen, kind) !== previous.task.digest) throw Error('复制时计划发生变化，请重新核对');
    save(join(job, 'task.json'), { ...previous.task, resumedFrom: previous.run });
    const circuit = join(frozen, 'circuit.json');
    const hasRecord = previous.result && existsSync(join(previous.run, 'circuit.json'));
    exit = await command('generate-cli.ts', hasRecord
      ? ['--resume', previous.run, '--output', run, circuit] : [circuit, run], context);
  } else throw Error('不支持的应用操作');
  const result = existsSync(join(run, 'result.json')) ? json(join(run, 'result.json')) : null;
  if (exit === 0 && result?.status === 'pass') {
    const folder = promoteDesign(run, kind); return { ...describeDesign(folder), folder: run };
  }
  return { status: context.cancelled() ? 'cancelled' : exit === 3 ? 'indeterminate' : 'fail', folder: run,
    message: result?.error ?? '任务未通过全部检查，请查看运行记录和保留的工程。',
    canResume: kind === 'new',
    runFolder: run };
}
