import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readDesign } from './exports.ts';
import { hasApproval, renderReview, reviewPlan } from './review.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const samples = 'eda-cli-validation/catalog-mismatch/';
const baselinePrefix = samples + 'recheck-exports/baseline';
const revisionPrefix = samples + 'recheck-exports/corrected';
const baseline = readDesign(new URL('../' + baselinePrefix, import.meta.url));
const saved = JSON.parse(readFileSync(join(root, samples, 'recheck-plan.json'), 'utf8'));
const quoted = {
  ...saved,
  plan: { ...saved.plan, sources: [
    '先查基准版 C2。把 C2 的标称容值从 10 nF 改为 100 nF，明确允许 C2 换成 100 nF 且保留原封装的物料。',
    '把 C2 的标称容值从 10 nF 改为 100 nF，明确允许 C2 换成 100 nF 且保留原封装的物料。',
    '全板的其他器件和所有原理图连线保持不变。',
  ] },
};

function run(planFile: string, requirement: string, extra: string[] = [], revision = revisionPrefix) {
  return spawnSync(process.execPath, [
    'eda-acceptance/agent-cli.ts', baselinePrefix, revision, requirement, samples + 'catalog.json',
    '--plan', planFile, ...extra,
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, DEEPSEEK_API_KEY: '' } });
}

test('旧计划、无效原文引用和漏掉的整句均需补充后核对', () => {
  assert.ok(reviewPlan(saved, baseline, saved.requirement).issues.length > 0);
  const review = reviewPlan(quoted, baseline, saved.requirement);
  assert.deepEqual(review.issues, []);
  const fabricated = structuredClone(quoted);
  fabricated.plan.sources[1] = '用户并没有说过这句话';
  assert.match(reviewPlan(fabricated, baseline, saved.requirement).issues.join(' '), /逐字原文引用/);
  const omission = { requirement: 'C2 改为 100 nF。保持全板连线。',
    plan: { checks: [{ type: 'keep_connectivity', networks: 'all' }], questions: [], sources: ['保持全板连线。'] } };
  const missing = reviewPlan(omission, baseline, omission.requirement);
  assert.match(missing.issues.join(' '), /C2 改为 100 nF/);
  assert.match(renderReview(missing, omission.requirement), /待补充/);
});

test('验收引用容忍空白折叠和标点宽度，仍核对否定词和完整原句', () => {
  const requirement = '全板  连线保持不变，禁止换料。';
  const review = (source: string) => reviewPlan({ requirement, plan: { questions: [],
    checks: [{ type: 'keep_connectivity', networks: 'all' }], sources: [source] } }, baseline, requirement);
  assert.deepEqual(review('全板\t连线保持不变,禁止换料.').issues, []);
  assert.match(review('全板 连线保持不变,允许换料.').issues.join(' '), /逐字原文引用/);
  assert.match(review('全板 连线保持不变,').issues.join(' '), /整句引用/);
});

test('确认绑定原文、检查项及基准内容，数组顺序变化不影响工程身份', () => {
  const review = reviewPlan(quoted, baseline, saved.requirement);
  const approval = { version: 1, digest: review.digest };
  assert.equal(hasApproval(approval, review.digest), true);
  const changed = structuredClone(quoted);
  changed.plan.checks[0].expected = '1uF';
  assert.equal(hasApproval(approval, reviewPlan(changed, baseline, saved.requirement).digest), false);
  const differentBaseline = structuredClone(baseline);
  differentBaseline.parts[0].schematicValue = '22nF';
  assert.notEqual(reviewPlan(quoted, differentBaseline, saved.requirement).digest, review.digest);
  const reordered = structuredClone(baseline);
  reordered.parts.reverse();
  reordered.nets.reverse().forEach(net => net.members.reverse());
  assert.equal(reviewPlan(quoted, reordered, saved.requirement).digest, review.digest);
  const newText = { ...quoted, requirement: saved.requirement + '新增要求。' };
  assert.notEqual(reviewPlan(newText, baseline, newText.requirement).digest, review.digest);
});

test('真实 CLI 未确认时停在待确认，确认后复跑三版，计划改动后确认失效', () => {
  const stage = mkdtempSync(join(tmpdir(), 'eda-review-test-'));
  assert.equal(dirname(stage), resolve(tmpdir()));
  try {
    const file = join(stage, 'plan.json');
    writeFileSync(file, JSON.stringify(quoted));
    // A missing revision proves the CLI stops before reading or evaluating it.
    const pending = run(file, saved.requirement, [], 'missing-revision');
    assert.equal(pending.status, 3, pending.stderr);
    const result = JSON.parse(pending.stdout);
    assert.equal(result.report.status, 'indeterminate');
    assert.deepEqual(result.report.checks, []);
    assert.deepEqual(result.review.issues, []);
    const wrongConfirmation = run(file, saved.requirement, ['--confirm-plan', 'wrong-digest']);
    assert.equal(wrongConfirmation.status, 3, wrongConfirmation.stderr);
    const confirm = run(file, saved.requirement, ['--confirm-plan', result.review.digest]);
    assert.equal(confirm.status, 0, confirm.stderr);
    for (const [name, expected] of [['revised', 2], ['corrected', 0], ['regression', 2]] as const) {
      const evaluated = run(file, saved.requirement, [], samples + 'recheck-exports/' + name);
      assert.equal(evaluated.status, expected, evaluated.stderr);
      assert.equal(JSON.parse(evaluated.stdout).planReview.confirmed, true);
    }
    const changed = structuredClone(quoted);
    changed.plan.checks[0].expected = '1uF';
    writeFileSync(file, JSON.stringify(changed));
    const invalidated = run(file, saved.requirement);
    assert.equal(invalidated.status, 3, invalidated.stderr);
    assert.equal(JSON.parse(invalidated.stdout).report.status, 'indeterminate');
  } finally {
    rmSync(stage, { recursive: true });
  }
});

test('擅加换料授权即使引用原文存在，也不能未经确认自动通过', () => {
  const stage = mkdtempSync(join(tmpdir(), 'eda-review-false-grant-'));
  assert.equal(dirname(stage), resolve(tmpdir()));
  try {
    const requirement = 'C2 改为 100 nF。保留 C2 的 BOM 采购料号。保持全板连线。';
    const invalid = structuredClone(quoted);
    invalid.requirement = requirement;
    invalid.plan.sources = [requirement, requirement, requirement];
    const file = join(stage, 'plan.json');
    writeFileSync(file, JSON.stringify(invalid));
    const result = run(file, requirement);
    assert.equal(result.status, 3, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.equal(response.report.status, 'indeterminate');
    assert.deepEqual(response.report.checks, []);
    assert.match(renderReview(response.review, requirement), /授权 C2 更换采购料号/);
    assert.match(renderReview(response.review, requirement), /保留 C2 的 BOM 采购料号/);
    invalid.plan.sources = ['C2 改为 100 nF。', 'C2 改为 100 nF。', '保持全板连线。'];
    writeFileSync(file, JSON.stringify(invalid));
    const incomplete = reviewPlan(invalid, baseline, requirement);
    const denied = run(file, requirement, ['--confirm-plan', incomplete.digest]);
    assert.equal(denied.status, 3, denied.stderr);
    assert.match(denied.stdout, /保留 C2 的 BOM 采购料号/);
  } finally {
    rmSync(stage, { recursive: true });
  }
});
