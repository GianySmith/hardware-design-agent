import {
  checkCapacitor, checkConnectivity, checkMaterialReplacement, compareDesigns, normalizeCapacitance, schematicValue, verdict,
} from './acceptance.ts';
import type { CatalogEntry } from './acceptance.ts';
import type { Design } from './exports.ts';

export type Check =
  | { type: 'set_value'; designator: string; expected: string; previous?: string }
  | { type: 'keep_connectivity'; networks: 'all' | string[] }
  | { type: 'allow_material_replacement'; designator: string }
  | { type: 'allow_renumber' };

export type RequirementPlan = { checks: Check[]; questions: string[]; sources?: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every(key => keys.includes(key));
}

export function parseRequirements(text: string, baseline: Design): RequirementPlan {
  const proposal: unknown = JSON.parse(text);
  if (!isRecord(proposal) || !hasOnlyKeys(proposal, ['checks', 'questions', 'sources']) ||
      !Array.isArray(proposal.checks) || !Array.isArray(proposal.questions)) {
    throw new Error('输出必须包含 checks 和 questions 两个数组');
  }
  if (proposal.checks.length > 20 || proposal.questions.length > 10 ||
      !proposal.questions.every(question => typeof question === 'string' && question.trim() && question.length <= 500)) {
    throw new Error('检查项或澄清问题不符合约定');
  }
  if (!proposal.checks.length && !proposal.questions.length) throw new Error('至少给出一个检查项或澄清问题');

  const designators = new Set(baseline.parts.map(part => part.designator));
  const checks: Check[] = [];
  const keys = new Set<string>();
  for (const item of proposal.checks) {
    let key: string;
    if (isRecord(item) && item.type === 'set_value' && hasOnlyKeys(item, ['type', 'designator', 'expected', 'previous']) &&
        typeof item.designator === 'string' && designators.has(item.designator) &&
        typeof item.expected === 'string' && item.expected.length <= 50 && normalizeCapacitance(item.expected) !== undefined &&
        (item.previous === undefined || (typeof item.previous === 'string' && item.previous.length <= 50 &&
          normalizeCapacitance(item.previous) !== undefined))) {
      key = `${item.type} ${item.designator}`;
      checks.push({ type: item.type, designator: item.designator, expected: item.expected,
        ...(item.previous === undefined ? {} : { previous: item.previous }) });
    } else if (isRecord(item) && item.type === 'allow_material_replacement' && hasOnlyKeys(item, ['type', 'designator']) &&
        typeof item.designator === 'string' && designators.has(item.designator)) {
      key = `${item.type} ${item.designator}`;
      checks.push({ type: item.type, designator: item.designator });
    } else if (isRecord(item) && item.type === 'keep_connectivity' && hasOnlyKeys(item, ['type', 'networks']) &&
        (item.networks === 'all' || (Array.isArray(item.networks) && item.networks.length > 0 &&
          new Set(item.networks).size === item.networks.length && item.networks.every(name =>
            typeof name === 'string' && baseline.nets.filter(net => net.name === name).length === 1)))) {
      key = item.type;
      checks.push({ type: item.type, networks: item.networks });
    } else if (isRecord(item) && item.type === 'allow_renumber' && hasOnlyKeys(item, ['type'])) {
      key = item.type;
      checks.push({ type: item.type });
    } else {
      throw new Error('检查类型、字段、容值或基准工程的位号及网络名有误');
    }
    if (keys.has(key)) throw new Error(`检查项重复或冲突：${key}`);
    keys.add(key);
  }
  if (checks.some(check => check.type === 'allow_material_replacement' && !keys.has(`set_value ${check.designator}`))) {
    throw new Error('换料授权必须指向同一基准位号的容值要求');
  }
  if (proposal.sources !== undefined && (!Array.isArray(proposal.sources) ||
      proposal.sources.length !== checks.length || !proposal.sources.every(source =>
        typeof source === 'string' && source.trim() && source.length <= 4000))) {
    throw new Error('sources 必须按检查项顺序逐条提供需求原文');
  }
  return { checks, questions: proposal.questions,
    ...(proposal.sources === undefined ? {} : { sources: proposal.sources as string[] }) };
}

export function evaluateRequirements(baseline: Design, revision: Design, plan: RequirementPlan, catalog: CatalogEntry[]) {
  if (plan.questions.length) return { status: 'indeterminate', questions: plan.questions, checks: [] };
  const comparison = compareDesigns(baseline, revision);
  const checks = plan.checks.map(check => {
    if (check.type === 'set_value') {
      const result = checkCapacitor(revision, comparison, check, catalog);
      const baselineValue = check.previous === undefined ? undefined : schematicValue(baseline, check.designator);
      const previous = check.previous === undefined ? undefined : {
        expected: check.previous, observed: baselineValue,
        status: verdict(normalizeCapacitance(baselineValue), normalizeCapacitance(check.previous)),
      };
      const statuses = [result.schematic.status, result.material.status, previous?.status];
      const status = statuses.includes('fail') ? 'fail' : statuses.includes('indeterminate') ? 'indeterminate' : 'pass';
      return { type: check.type, status, ...result, previous };
    }
    if (check.type === 'allow_material_replacement') {
      const reference = comparison.oldToNew.get(check.designator);
      const target = plan.checks.find(item => item.type === 'set_value' && item.designator === check.designator);
      const replacement = checkMaterialReplacement(baseline.materials.get(check.designator),
        reference ? revision.materials.get(reference) : undefined, target?.type === 'set_value' ? target.expected : undefined, catalog);
      return { type: check.type, designator: check.designator, reference, status: replacement.status, replacement };
    }
    if (check.type === 'keep_connectivity') return { type: check.type, ...checkConnectivity(comparison, check.networks) };
    return { type: check.type, status: 'pass', renumbered: comparison.renumbered };
  });
  const replacementByReference = new Map(checks.flatMap(check =>
    check.type === 'allow_material_replacement' ? [[check.designator, check.status] as const] : []));
  const pendingMaterial = comparison.materialChanges.filter(change => replacementByReference.get(change.before) === 'indeterminate');
  const unapproved = {
    renumbered: plan.checks.some(check => check.type === 'allow_renumber') ? [] : comparison.renumbered,
    connectivity: comparison.connectivity,
    material: comparison.materialChanges.filter(change => {
      const authorization = replacementByReference.get(change.before);
      return authorization !== 'pass' && authorization !== 'indeterminate';
    }),
    values: comparison.valueChanges.filter(change => !checks.some(check => {
      if (!('schematic' in check) || check.schematic?.status !== 'pass' ||
          (check.previous && check.previous.status !== 'pass') || check.reference !== change.after) return false;
      const newValue = normalizeCapacitance(change.newValue);
      return newValue !== undefined && newValue === normalizeCapacitance(check.schematic.expected);
    })),
  };
  const hasUnapproved = unapproved.renumbered.length || unapproved.material.length || unapproved.values.length ||
    unapproved.connectivity.added.length || unapproved.connectivity.removed.length;
  const status = hasUnapproved || checks.some(check => check.status === 'fail') ? 'fail'
    : !checks.length || checks.some(check => check.status === 'indeterminate') ? 'indeterminate' : 'pass';
  return { status, checks, unapproved, ...(pendingMaterial.length ? { pendingMaterial } : {}) };
}
