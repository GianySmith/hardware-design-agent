import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Complete, Message } from '../../eda-acceptance/agent.ts';
import type { LibraryTools } from '../../eda-generation/generation-planner.ts';

const [installPath, outputPath, ...rest] = process.argv.slice(2);
if (!installPath || !outputPath || rest.length)
  throw Error('用法为 <安装目录>/runtime/node.exe desktop/verification/replay-release.ts <安装目录> <新输出目录>');
const install = resolve(installPath), output = resolve(outputPath);
assert.equal(resolve(process.execPath).toLowerCase(), join(install, 'runtime', 'node.exe').toLowerCase(),
  '请使用该安装包自带的 Node 执行');
const fixtures = fileURLToPath(new URL('../../eda-generation/examples/', import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const load = (path: string) => import(pathToFileURL(join(install, 'app', path)).href);
const { appAction, desktopPlanDigest, promoteDesign } = await load('desktop/app-service.ts') as typeof import('../app-service.ts');
const { planGeneration } = await load('eda-generation/generation-planner.ts') as typeof import('../../eda-generation/generation-planner.ts');
const { planRevision } = await load('eda-generation/revision-planner.ts') as typeof import('../../eda-generation/revision-planner.ts');
const { makeRevisionReview, renderRevisionReview, baselineFingerprint } = await load('eda-generation/revision-review.ts') as
  typeof import('../../eda-generation/revision-review.ts');
const { exportLcedaProject } = await load('eda-acceptance/lceda.ts') as typeof import('../../eda-acceptance/lceda.ts');
const { parseDesignExports } = await load('eda-acceptance/exports.ts') as typeof import('../../eda-acceptance/exports.ts');
const { parseCircuit } = await load('eda-generation/circuit.ts') as typeof import('../../eda-generation/circuit.ts');
const build = read(join(install, 'build-info.json'));
mkdirSync(dirname(output), { recursive: true });
mkdirSync(output);
const capture = (message: string) => {
  const line = new Date().toISOString() + ' ' + message;
  appendFileSync(join(output, 'execution.log'), line + '\n');
  console.log(line);
};
const context = { progress: capture, cancelled: () => false, cancelFile: join(output, 'cancel') };
const report = { version: build.version, sourceCommit: build.sourceBaseCommit, sourceDirty: build.sourceDirty, node: process.version,
  planning: 'archived-model-replies', cases: {} as Record<string, unknown> };
const recordProgress = () => save(join(output, 'release-replay.json'), report);
recordProgress();

function replay(name: string) {
  const path = join(fixtures, name, 'planning-record.json');
  const file = readFileSync(path, 'utf8');
  const archived = JSON.parse(file) as { requirement: string; status: string; model: string; questions: string[];
    messages: Message[]; plan?: unknown; proposal?: unknown };
  const replies = archived.messages.filter(message => message.role === 'assistant');
  const toolResults = new Map(archived.messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, message.content]));
  const operations = new Map<string, unknown>();
  for (const reply of replies) {
    for (const call of reply.tool_calls ?? []) {
      const { lcsc, keyword } = JSON.parse(call.function.arguments);
      if (call.function.name === 'lookup_part' || call.function.name === 'search_parts') {
        const result = toolResults.get(call.id);
        assert.equal(typeof result, 'string', '缺少存档的器件库工具结果');
        operations.set(call.function.name + ':' + (lcsc ?? keyword), JSON.parse(result!));
      }
    }
  }
  const lookup = (key: string) => {
    if (!operations.has(key)) throw Error('存档缺少器件证据 ' + key);
    return structuredClone(operations.get(key));
  };
  const library: LibraryTools = { lookup: async lcsc => lookup('lookup_part:' + lcsc) as Awaited<ReturnType<LibraryTools['lookup']>>,
    search: async keyword => lookup('search_parts:' + keyword) };
  let index = 0;
  const complete: Complete = async () => {
    assert.ok(index < replies.length, '存档缺少下一轮模型回复');
    return structuredClone(replies[index++]);
  };
  const evidence = { model: archived.model, sha256: createHash('sha256').update(file).digest('hex') };
  return { archived, complete, library, evidence, assertFinished: () => assert.equal(index, replies.length) };
}

async function applyPlan(folder: string, kind: 'new' | 'revision', baseline?: string, engineDigest = '') {
  const digest = desktopPlanDigest(folder, kind);
  save(join(folder, 'desktop-plan.json'), { version: 2, kind, baseline, digest, engineDigest });
  const review = await appAction({ operation: 'review', planFolder: folder, workspace: output }, context);
  assert.equal(review.status, 'pending_review');
  await assert.rejects(appAction({ operation: 'apply', planFolder: folder, digest: 'unconfirmed', workspace: output }, context), /计划已变化/);
  const execution = await appAction({ operation: 'apply', planFolder: folder, digest, workspace: output }, context);
  assert.equal(execution.status, 'pass', String(execution.message));
  const design = String(execution.design);
  const actual = read(join(design, 'verification.json'));
  assert.equal(actual.pcbResult.manufacturing.status, 'pass');
  assert.equal(actual.pcbResult.reopenedInspection.ratlines.total, 0);
  assert.equal(actual.pcbResult.reopenedInspection.drc.totalCount, 0);
  const comparison = execution.comparison as ReturnType<typeof import('../revision-comparison.ts').revisionComparison>;
  return { design, actual, comparison, projectFile: String(execution.projectFile) };
}

capture('案例 1 重放 RC 新建需求');
const generation = replay('rc-generated/planning');
const planned = await planGeneration(generation.archived.requirement, generation.library, generation.complete);
generation.assertFinished();
assert.equal(planned.status, 'pending_review');
assert.deepEqual(planned.plan, generation.archived.plan);
assert.equal(planned.plan?.components.length, 4);
assert.equal(planned.plan?.nets.length, 3);
const newPlan = join(output, 'new-plan');
mkdirSync(newPlan);
save(join(newPlan, 'planning-record.json'), { ...planned, replySource: generation.evidence });
save(join(newPlan, 'circuit.json'), planned.plan);
writeFileSync(join(newPlan, 'review.md'), readFileSync(join(fixtures, 'rc-generated/planning/review.md')));
const generated = await applyPlan(newPlan, 'new');
assert.deepEqual(generated.actual.engineResult.erc, { errors: 0, warnings: 0, unknown: 0 });
const generationCopper = generated.actual.pcbResult.reopenedInspection.copper.length;
report.cases.new = { status: 'pass', design: generated.design, replySource: generation.evidence, copper: generationCopper };
recordProgress();

capture('案例 2 在刚生成的 RC 板上执行换料');
const revision = replay('rc-revision-agent/planning');
const priorExports = exportLcedaProject(pathToFileURL(generated.projectFile));
const fingerprint = baselineFingerprint(generated.design);
const baseline = parseDesignExports(priorExports);
const revised = await planRevision(revision.archived.requirement, planned.plan!, baseline, revision.library, revision.complete);
revision.assertFinished();
assert.equal(revised.status, 'pending_review');
assert.deepEqual(revised.proposal, revision.archived.proposal);
const revisionPlan = join(output, 'revision-plan');
mkdirSync(revisionPlan);
const review = makeRevisionReview(fingerprint.digest, revised.requirement, revised.proposal!, planned.plan!);
save(join(revisionPlan, 'review.json'), review);
save(join(revisionPlan, 'planning-record.json'), { ...revised, replySource: revision.evidence });
save(join(revisionPlan, 'baseline-exports.json'), priorExports);
save(join(revisionPlan, 'baseline-files.json'), fingerprint);
writeFileSync(join(revisionPlan, 'review.md'), renderRevisionReview(review, planned.plan!,
  new Map([...baseline.materials].map(([ref, value]) => [ref, value.displayedValue]))));
const updated = await applyPlan(revisionPlan, 'revision', generated.design, review.digest);
assert.equal(updated.actual.engineResult.pcbPreservation.status, 'pass');
assert.equal(updated.actual.engineResult.pcbPreservation.copperCount, generationCopper);
assert.equal(updated.actual.engineResult.pcbBomVerification.status, 'pass');
const frequency = updated.actual.engineResult.metrics.after.nominalHz;
assert.ok(Math.abs(frequency - 79.58) < 0.01);
assert.equal(baselineFingerprint(generated.design).digest, fingerprint.digest);
report.cases.revision = { status: 'pass', design: updated.design, replySource: revision.evidence, copperPreserved: generationCopper,
  nominalFrequencyHz: frequency };
recordProgress();

capture('案例 3 重放缺参数需求');
const missing = replay('clarification');
const clarified = await planGeneration(missing.archived.requirement, missing.library, missing.complete);
missing.assertFinished();
assert.equal(clarified.status, 'indeterminate');
assert.equal(clarified.plan, null);
assert.deepEqual(clarified.questions, missing.archived.questions);
assert.ok(clarified.questions.length > 0);
const clarification = join(output, 'clarification');
mkdirSync(clarification);
save(join(clarification, 'planning-record.json'), { ...clarified, replySource: missing.evidence });
assert.equal(existsSync(join(clarification, 'circuit.json')), false);
report.cases.clarification = { status: 'indeterminate', questions: clarified.questions, replySource: missing.evidence };
recordProgress();

capture('打开已复验的 555 基准板');
const breathingSource = join(fixtures, '555-breathing-layout-verified');
const breathingBase = promoteDesign(breathingSource, 'new', join(output, '555-baseline'));
const breathingCircuit = parseCircuit(read(join(breathingBase, 'circuit.json')));
const breathingBuild = read(join(breathingBase, 'verification.json'));
assert.equal(breathingBuild.pcbResult.reopenedInspection.copper.length, 320);
assert.equal(breathingBuild.pcbResult.reopenedInspection.viaCount, 26);
const baseIdentity = baselineFingerprint(breathingBase);
const index = baseIdentity.files.find(([path]) => path.endsWith('.eprj3'));
assert.ok(index);
const breathingExports = exportLcedaProject(pathToFileURL(join(breathingBase, index[0])));
const breathingDesign = parseDesignExports(breathingExports);

for (const test of [{ id: 'r7', copper: 0, vias: 0 }, { id: 'testpoint', copper: 5, vias: 1 }]) {
  capture(test.id === 'r7' ? '案例 4 对 555 板换料并对比名义载波' : '案例 5 对 555 板新增测试点并局部补线');
  const saved = replay('555-incremental-verified/' + test.id);
  const planned = await planRevision(saved.archived.requirement, breathingCircuit, breathingDesign, saved.library, saved.complete);
  saved.assertFinished();
  assert.equal(planned.status, 'pending_review');
  assert.deepEqual(planned.proposal, saved.archived.proposal);
  const review = makeRevisionReview(baseIdentity.digest, planned.requirement, planned.proposal!, breathingCircuit);
  const folder = join(output, '555-plan-' + test.id);
  mkdirSync(folder);
  save(join(folder, 'review.json'), review);
  save(join(folder, 'planning-record.json'), { ...planned, replySource: saved.evidence });
  save(join(folder, 'baseline-exports.json'), breathingExports);
  save(join(folder, 'baseline-files.json'), baseIdentity);
  writeFileSync(join(folder, 'review.md'), renderRevisionReview(review, breathingCircuit,
    new Map([...breathingDesign.materials].map(([ref, value]) => [ref, value.displayedValue]))));
  const execution = await applyPlan(folder, 'revision', breathingBase, review.digest);
  const changed = execution.actual.engineResult;
  const pcbEvidence = execution.actual.pcbResult;
  assert.equal(changed.pcbPreservation.status, 'pass');
  assert.equal(changed.pcbPreservation.copperCount, 320 + test.copper);
  assert.equal(changed.pcbPreservation.viaCount, 26 + test.vias);
  assert.equal(changed.breathingMetrics.after.status, 'calculated');
  assert.equal(pcbEvidence.manufacturing.files.filter((file: { name: string }) => /\.drl$/i.test(file.name)).length, 2);
  assert.equal(execution.comparison?.status, 'verified');
  assert.equal(baselineFingerprint(breathingBase).digest, baseIdentity.digest);
  report.cases['555-' + test.id] = { status: 'pass', design: execution.design, replySource: saved.evidence,
    copperPreserved: 320, viasPreserved: 26, addedCopper: test.copper, addedVias: test.vias,
    comparison: execution.comparison, beforePcbInspection: changed.baselinePcbInspection };
  recordProgress();
}
capture('五个案例均完成核对，结果位于 ' + output);
