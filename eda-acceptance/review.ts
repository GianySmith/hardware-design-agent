import { createHash } from 'node:crypto';
import type { Design } from './exports.ts';
import { parseRequirements } from './requirements.ts';
import type { Check } from './requirements.ts';
import { normalizeSourceQuote, sourceSentences } from './source-quotes.ts';

export function describeCheck(check: Check) {
  switch (check.type) {
    case 'set_value': return `${check.designator} 标称容值 ${check.previous ?? '以基准版为准'} → ${check.expected}`;
    case 'keep_connectivity': return `保持连线 ${check.networks === 'all' ? '全板' : check.networks.join('、')}`;
    case 'allow_material_replacement': return `授权 ${check.designator} 更换采购料号，须满足目标容量和原封装`;
    case 'allow_renumber': return '授权全板重新分配位号';
  }
}

export function reviewPlan(saved: unknown, baseline: Design, requirement: string) {
  if (!saved || typeof saved !== 'object' || !('requirement' in saved) ||
      saved.requirement !== requirement || !('plan' in saved)) throw new Error('检查项文件与本次需求不同');
  const plan = parseRequirements(JSON.stringify(saved.plan), baseline);
  const issues = [...plan.questions];
  const sources = plan.sources ?? [];
  const normalizedSources = sources.map(normalizeSourceQuote);
  const normalizedRequirement = normalizeSourceQuote(requirement);
  const rows = plan.checks.map((check, index) => {
    const source = sources[index];
    const normalizedSource = normalizedSources[index];
    const valid = !!normalizedSource && normalizedRequirement.includes(normalizedSource);
    if (!valid) issues.push(`检查项 ${index + 1} 缺少有效的逐字原文引用`);
    return { number: index + 1, description: describeCheck(check), source, valid,
      authorization: check.type === 'allow_material_replacement' || check.type === 'allow_renumber' };
  });
  const sentences = sourceSentences(requirement).map(text => {
    const normalized = normalizeSourceQuote(text);
    const checks = rows.filter(row => row.valid && normalizedSources[row.number - 1].includes(normalized)).map(row => row.number);
    if (!checks.length) issues.push(`尚无整句引用对应的原文「${text}」`);
    return { text, checks };
  });
  if (!plan.checks.length) issues.push('尚无可执行的检查项');
  const stableBaseline = {
    pageId: baseline.pageId,
    parts: [...baseline.parts].sort((a, b) => a.primitiveId.localeCompare(b.primitiveId)),
    materials: [...baseline.materials].sort(([a], [b]) => a.localeCompare(b)),
    nets: baseline.nets.map(net => ({ name: net.name, members: [...net.members].sort() }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
  const digest = createHash('sha256').update(JSON.stringify({ version: 1, requirement, plan, baseline: stableBaseline })).digest('hex');
  return { plan, rows, sentences, issues, digest };
}

export function hasApproval(approval: unknown, digest: string) {
  return !!approval && typeof approval === 'object' && 'version' in approval && approval.version === 1 &&
    'digest' in approval && approval.digest === digest;
}

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_{}\[\]|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

export function renderReview(review: ReturnType<typeof reviewPlan>, requirement: string, approved = false) {
  const lines = ['# 改版需求核对', '', approved ? '**计划已确认**' : '**待确认检查项**', '',
    requirement.split(/\r?\n/).map(escape).join(' '), '', '## 原句与检查项', '',
    '| 需求原句 | 对应检查项 |', '| --- | --- |',
    ...review.sentences.map(row => `| ${escape(row.text)} | ${row.checks.join('、') || '待补充'} |`),
    '', '## 将执行的检查项', '', '| 编号 | 检查或授权范围 | 原文引用 |', '| --- | --- | --- |',
    ...review.rows.map(row => `| ${row.number} | ${row.authorization ? '**' + escape(row.description) + '**' : escape(row.description)} | ${escape(row.source ?? '待补充')} |`)];
  if (review.issues.length) lines.push('', '## 需处理', '', ...review.issues.map(issue => `- ${escape(issue)}`));
  lines.push('', '请核对目标值、否定条件、范围与原文是否一致。原文引用仅用于定位，语义仍需人工核对。',
    '', `本次核对摘要为 \`${review.digest}\`。`);
  return lines.join('\n') + '\n';
}
