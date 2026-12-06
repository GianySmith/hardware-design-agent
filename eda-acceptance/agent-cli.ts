import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { CatalogEntry } from './acceptance.ts';
import { normalizeCapacitance } from './acceptance.ts';
import { configureModel, planRequirements } from './agent.ts';
import { readDesign } from './exports.ts';
import { readLcedaProject } from './lceda.ts';
import { renderMarkdown } from './report.ts';
import { evaluateRequirements, parseRequirements } from './requirements.ts';
import { hasApproval, renderReview, reviewPlan } from './review.ts';

const i2cRequirement = '先查基准版网络。要求 SDA 和 SCL 保持原来的引脚连接，允许全板重新分配位号。';
const materialRequirement = '先查一下基准版 C2。把 C2 的标称值改成 100 nF，全板原理图连线要保持不变。';
const recheckRequirement = '先查基准版 C2。把 C2 的标称容值从 10 nF 改为 100 nF，明确允许 C2 换成 100 nF 且保留原封装的物料。全板的其他器件和所有原理图连线保持不变。';
const projectFile = 'i2c-acceptance-1796449335781.eprj3';
const cases = {
  renumber: { folder: 'i2c', revision: 'renumbered', requirement: i2cRequirement, catalog: undefined },
  swap: { folder: 'i2c', revision: 'swapped', requirement: i2cRequirement, catalog: undefined },
  material: { folder: 'catalog-mismatch', revision: 'revised', requirement: materialRequirement,
    catalog: 'catalog-mismatch/catalog.json' },
  'c2-first': { folder: 'catalog-mismatch', revision: 'revised', requirement: recheckRequirement,
    catalog: 'catalog-mismatch/catalog.json' },
  'c2-fixed': { folder: 'catalog-mismatch', revision: 'corrected', requirement: recheckRequirement,
    catalog: 'catalog-mismatch/catalog.json' },
  'c2-regression': { folder: 'catalog-mismatch', revision: 'regression', requirement: recheckRequirement,
    catalog: 'catalog-mismatch/catalog.json' },
};

function readCatalog(source?: URL): CatalogEntry[] {
  if (!source) return [];
  const entries: unknown = JSON.parse(readFileSync(source, 'utf8'));
  if (!Array.isArray(entries) || !entries.every(entry => entry &&
      ['supplier', 'supplierPart', 'manufacturerPart', 'capacitance', 'source'].every(key =>
        typeof entry[key] === 'string' && entry[key].trim()) && normalizeCapacitance(entry.capacitance) !== undefined &&
        (entry.package === undefined || (typeof entry.package === 'string' && entry.package.trim())))) {
    throw new Error('物料规格文件缺少有效的供应商、料号、型号、容值或证据来源');
  }
  return entries;
}

async function main(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    demo: { type: 'boolean' }, 'i2c-demo': { type: 'boolean' }, 'i2c-project-demo': { type: 'boolean' },
    projects: { type: 'boolean' }, case: { type: 'string' }, format: { type: 'string', default: 'json' },
    output: { type: 'string' }, plan: { type: 'string' }, 'save-plan': { type: 'string' },
    'review-plan': { type: 'boolean' }, 'confirm-plan': { type: 'string' },
  } });
  if (values.format !== 'json' && values.format !== 'markdown') throw new Error('输出格式应为 json 或 markdown');
  const selectors = [values.demo, values['i2c-demo'], values['i2c-project-demo'], values.projects, values.case];
  if (selectors.filter(value => value !== undefined).length > 1) throw new Error('每次运行只选择一种工程输入方式');
  let baselinePath: URL;
  let revisionPath: URL;
  let catalogPath: URL | undefined;
  let requirement: string;
  let input = 'snapshot';
  const sample = new URL('../eda-cli-validation/', import.meta.url);
  if (values.case !== undefined || values['i2c-project-demo']) {
    const selected = values.case ?? 'swap';
    if (positionals.length > 1 || !Object.hasOwn(cases, selected)) {
      throw new Error(`案例可选 ${Object.keys(cases).join('、')}，每次可附一个改版需求`);
    }
    const fixture = cases[selected as keyof typeof cases];
    input = 'project';
    baselinePath = new URL(`${fixture.folder}/projects/baseline/${projectFile}`, sample);
    revisionPath = new URL(`${fixture.folder}/projects/${fixture.revision}/${projectFile}`, sample);
    catalogPath = fixture.catalog ? new URL(fixture.catalog, sample) : undefined;
    requirement = positionals[0] ?? fixture.requirement;
  } else if (values['i2c-demo'] && positionals.length <= 1) {
    baselinePath = new URL('i2c/baseline', sample);
    revisionPath = new URL('i2c/swapped', sample);
    requirement = positionals[0] ?? i2cRequirement;
  } else if (values.demo && positionals.length <= 1) {
    baselinePath = new URL('renumber/baseline', sample);
    revisionPath = new URL('catalog-mismatch/revised', sample);
    catalogPath = new URL('catalog-mismatch/catalog.json', sample);
    requirement = positionals[0] ?? materialRequirement;
  } else if (!values.demo && !values['i2c-demo'] && (positionals.length === 3 || positionals.length === 4)) {
    input = values.projects ? 'project' : 'snapshot';
    baselinePath = pathToFileURL(positionals[0]);
    revisionPath = pathToFileURL(positionals[1]);
    requirement = positionals[2];
    catalogPath = positionals[3] ? pathToFileURL(positionals[3]) : undefined;
  } else {
    throw new Error('用法为 agent-cli.ts --case <案例>，或 agent-cli.ts [--projects] <基准路径> <新版路径> <需求> [物料规格 JSON]');
  }
  if (values.plan !== undefined && values['save-plan'] !== undefined) throw new Error('请选择读取或保存检查项');
  if ((values['review-plan'] || values['confirm-plan']) && !values.plan) throw new Error('核对或确认时请用 --plan 指定文件');
  const reportPath = values.output === undefined ? undefined : resolve(values.output);
  const planPath = values.plan === undefined ? undefined : resolve(values.plan);
  const savePlanPath = values['save-plan'] === undefined ? undefined : resolve(values['save-plan']);
  const extension = values.format === 'markdown' ? '.md' : '.json';
  if (reportPath && !reportPath.toLowerCase().endsWith(extension)) throw new Error(`报告输出文件应以 ${extension} 结尾`);
  if (reportPath && catalogPath && pathToFileURL(reportPath).href.toLowerCase() === catalogPath.href.toLowerCase()) {
    throw new Error('报告文件不能覆盖输入的物料规格');
  }
  if (reportPath && [planPath, savePlanPath].some(path => path?.toLowerCase() === reportPath.toLowerCase())) {
    throw new Error('报告文件与检查项文件必须使用不同路径');
  }
  if (reportPath && planPath && reportPath.toLowerCase() === (planPath + '.approval.json').toLowerCase()) {
    throw new Error('报告文件不能覆盖计划确认记录');
  }
  const emit = (output: string, exitCode: number) => {
    if (reportPath) {
      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, output, 'utf8');
    }
    process.stdout.write(output);
    process.exitCode = exitCode;
  };
  const catalog = readCatalog(catalogPath);
  const read = input === 'project' ? readLcedaProject : readDesign;
  const baseline = read(baselinePath);
  const planRequirementsForRun = async () => {
    if (planPath) {
      const saved = JSON.parse(readFileSync(planPath, 'utf8'));
      if (saved?.requirement !== requirement || !saved.plan) throw new Error('已保存检查项对应的改版需求与本次输入不同');
      return { plan: parseRequirements(JSON.stringify(saved.plan), baseline), queried: [], model: undefined };
    }
    const { model, complete } = configureModel();
    return { ...await planRequirements(requirement, baseline, complete), model };
  };
  const planned = await planRequirementsForRun();
  const { plan, queried, model } = planned;
  if (savePlanPath) {
    writeFileSync(savePlanPath, JSON.stringify({ requirement, plan }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  }
  const review = reviewPlan({ requirement, plan }, baseline, requirement);
  const approvalPath = planPath ? planPath + '.approval.json' : undefined;
  const approved = approvalPath && existsSync(approvalPath)
    ? hasApproval(JSON.parse(readFileSync(approvalPath, 'utf8')), review.digest) : false;
  if (values['confirm-plan']) {
    if (values['confirm-plan'] !== review.digest || review.issues.length) {
      emit(renderReview(review, requirement) + '\n请补充原文引用、解决问题，并核对本次摘要后再确认。\n', 3);
      return;
    }
    writeFileSync(approvalPath!, JSON.stringify({ version: 1, digest: review.digest, confirmedAt: new Date().toISOString() }, null, 2) + '\n');
    emit(values.format === 'markdown' ? renderReview(review, requirement, true) :
      JSON.stringify({ status: 'confirmed', review }, null, 2) + '\n', 0);
    return;
  }
  if (values['review-plan'] || !approved || review.issues.length) {
    const reviewOutput = values.format === 'markdown' || values['review-plan']
      ? renderReview(review, requirement)
      : JSON.stringify({ input, model, queried, plan, report: { status: 'indeterminate', checks: [],
        questions: ['请逐项核对原文与检查项，再明确确认此计划', ...review.issues] }, review }, null, 2) + '\n';
    emit(reviewOutput, 3);
    return;
  }
  const revision = read(revisionPath);
  const report = evaluateRequirements(baseline, revision, plan, catalog);
  const displayPath = (url: URL) => {
    const absolute = fileURLToPath(url);
    const repoPath = relative(fileURLToPath(new URL('../', import.meta.url)), absolute);
    return (repoPath === '..' || repoPath.startsWith('..' + sep) || isAbsolute(repoPath) ? absolute : repoPath).replaceAll('\\', '/');
  };
  const output = values.format === 'markdown'
    ? renderMarkdown({ baseline: displayPath(baselinePath), revision: displayPath(revisionPath), requirement, model, report,
      planSource: planPath ? displayPath(pathToFileURL(planPath)) : undefined }) + '\n' + renderReview(review, requirement, true)
    : JSON.stringify({ input, model, ...(planPath ? { planSource: displayPath(pathToFileURL(planPath)) } : {}),
      queried, plan, planReview: { confirmed: true, digest: review.digest }, report }, null, 2) + '\n';
  emit(output, report.status === 'pass' ? 0 : report.status === 'fail' ? 2 : 3);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '验收入口运行失败');
  process.exitCode = 1;
});
