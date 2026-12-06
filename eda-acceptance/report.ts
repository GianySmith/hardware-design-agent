import type { evaluateRequirements } from './requirements.ts';

type Report = ReturnType<typeof evaluateRequirements>;
type Renumber = { before: string; after: string };
type ReportInput = {
  baseline: string;
  revision: string;
  requirement: string;
  model?: string;
  planSource?: string;
  report: Report;
};

function statusLabel(status: string) {
  return status === 'pass' ? '通过' : status === 'fail' ? '失败' : '待确认';
}

function cell(value?: string | number | null) {
  return value == null || value === '' ? '—' : String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_{}\[\]|]/g, '\\$&').replace(/[\r\n\t]+/g, ' ');
}

function sourceLink(source: string) {
  try {
    const url = new URL(source);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `[查看物料规格](${url.href.replaceAll('(', '%28').replaceAll(')', '%29')})`;
    }
  } catch {
    // The catalog can also cite a local document or a reference number.
  }
  return cell(source);
}

function renamedPins(mapping: Renumber[]) {
  const ordered = [...mapping].sort((a, b) => b.before.length - a.before.length);
  return (pins: string[]) => pins.map(pin => {
    const match = ordered.find(ref => pin.startsWith(ref.before + '-'));
    return match ? match.after + pin.slice(match.before.length) : pin;
  });
}

export function renderMarkdown({ baseline, revision, requirement, model, planSource, report }: ReportInput) {
  const lines = ['# PCB 改版验收报告', '', `**验收结论：${statusLabel(report.status)}**`];
  if (report.checks.length) {
    const labels = report.checks.map(check => {
      switch (check.type) {
        case 'set_value': return `${cell(check.reference)} 容值与物料`;
        case 'allow_material_replacement': return `${cell(check.designator)} 换料授权`;
        case 'keep_connectivity': return '连线保持';
        case 'allow_renumber': return '位号重排';
      }
    });
    const passed = labels.filter((_, index) => report.checks[index].status === 'pass');
    const flagged = labels.flatMap((label, index) => {
      const { status } = report.checks[index];
      return status === 'pass' ? [] : [`${label}（${statusLabel(status)}）`];
    });
    const changes = report.unapproved;
    if (changes?.material.length) flagged.push(`未获授权的物料变更 ${changes.material.map(row => cell(row.before)).join('、')}`);
    if (changes?.values.length) flagged.push(`未获授权的标称值变更 ${changes.values.map(row => cell(row.before)).join('、')}`);
    if (changes?.renumbered.length) flagged.push('未获授权的位号变更');
    if (changes && !report.checks.some(check => check.type === 'keep_connectivity' && check.status === 'fail') &&
        (changes.connectivity.added.length || changes.connectivity.removed.length)) flagged.push('未获授权的连线变更');
    if (passed.length) lines.push('', `**已通过** ${passed.join('、')}`);
    if (flagged.length) lines.push('', `**需处理** ${flagged.join('、')}`);
  }
  lines.push('',
    `- **基准输入** ${cell(baseline)}`, `- **新版输入** ${cell(revision)}`,
    `- **改版需求** ${cell(requirement)}`,
    planSource ? `- **复用检查项** ${cell(planSource)}` : `- **需求解析模型** ${cell(model)}`);
  if ('questions' in report && report.questions?.length) {
    lines.push('', '## 待确认事项', '', ...report.questions.map(question => `- ${cell(question)}`));
    return lines.join('\n') + '\n';
  }

  const allowedRenumber = report.checks.flatMap(check => 'renumbered' in check ? check.renumbered ?? [] : []);
  const toRevision = renamedPins([...allowedRenumber, ...(report.unapproved?.renumbered ?? [])]);
  lines.push('', '## 检查结果');
  for (const check of report.checks) {
    if (check.type === 'set_value' && check.schematic && check.material) {
      const { schematic, material } = check;
      lines.push('', `### ${cell(check.reference)} 容值与物料 · ${statusLabel(check.status)}`, '',
        '| 检查项 | 预期 | 实际证据 | 结果 |', '| --- | --- | --- | --- |',
        ...(check.previous ? [`| 基准原理图标称容值 | ${cell(check.previous.expected)} | ${cell(check.previous.observed)} | ${statusLabel(check.previous.status)} |`] : []),
        `| 原理图标称容值 | ${cell(schematic.expected)} | ${cell(schematic.observed)} | ${statusLabel(schematic.status)} |`,
        `| BOM 所用物料的实际容值 | 与原理图一致 | 料号 ${cell(material.supplierPart)}，实际规格 ${cell(material.evidence?.capacitance)} | ${statusLabel(material.status)} |`,
        '', `BOM 显示的标称容值为 **${cell(material.bomDisplayedValue)}**。`);
      if (material.evidence) {
        lines.push('', `独立规格来自 ${cell(material.evidence.supplier)}，制造商型号 ${cell(material.evidence.manufacturerPart)}。 ${sourceLink(material.evidence.source)}`);
      }
    } else if (check.type === 'allow_material_replacement') {
      const { before, after, expected, oldEvidence, newEvidence, capacity, footprint, physicalPackage } = check.replacement;
      lines.push('', `### ${cell(check.designator)} 换料授权 · ${statusLabel(check.status)}`, '',
        `基准 BOM 料号 **${cell(before?.supplierPart)}**，新版 BOM 料号 **${cell(after?.supplierPart)}**。`, '',
        '| 检查项 | 预期 | 实际证据 | 结果 |', '| --- | --- | --- | --- |',
        `| 物料实际容值 | ${cell(expected)} | ${cell(newEvidence?.capacitance)} | ${statusLabel(capacity)} |`,
        `| EDA 封装 | ${cell(before?.footprint)} | ${cell(after?.footprint)} | ${statusLabel(footprint)} |`,
        `| 独立物料封装规格 | ${cell(oldEvidence?.package)} | ${cell(newEvidence?.package)} | ${statusLabel(physicalPackage)} |`);
      if (oldEvidence) lines.push('', `基准料 ${cell(oldEvidence.manufacturerPart)}。 ${sourceLink(oldEvidence.source)}`);
      if (newEvidence && before?.supplierPart !== after?.supplierPart) {
        lines.push('', `新版料 ${cell(newEvidence.manufacturerPart)}。 ${sourceLink(newEvidence.source)}`);
      }
    } else if (check.type === 'allow_renumber') {
      const renumbered = check.renumbered ?? [];
      lines.push('', `### 位号重排 · ${statusLabel(check.status)}`, '', `需求允许位号重排，共 ${renumbered.length} 个器件更换位号。`);
      if (renumbered.length) lines.push('', '| 基准位号 | 新版位号 |', '| --- | --- |',
        ...renumbered.map(ref => `| ${cell(ref.before)} | ${cell(ref.after)} |`));
    } else if (check.type === 'keep_connectivity') {
      lines.push('', `### 连线保持 · ${statusLabel(check.status)}`);
      if (check.swaps?.length) {
        lines.push('', '| 基准引脚 | 新版引脚 | 基准网络 | 新版网络 |', '| --- | --- | --- | --- |',
          ...check.swaps.flatMap(swap => swap.pins.map(pin =>
            `| ${cell(pin.baseline)} | ${cell(pin.revised)} | ${cell(pin.from)} | ${cell(pin.to)} |`)));
      }
      if (check.networks?.length) {
        lines.push('', '| 网络 | 基准端点 | 新版相关网络与端点（新版位号） | 结果 |', '| --- | --- | --- | --- |',
          ...check.networks.map(net => {
            const observed = net.observedNets?.map(group => `${group.name}：${toRevision(group.members).join('、')}`).join('；');
            return `| ${cell(net.name)} | ${cell(net.expectedPins?.join('、'))} | ${cell(observed)} | ${statusLabel(net.status)} |`;
          }));
      } else if (check.networkCount !== undefined) {
        lines.push('', `按全板检查基准工程中的 ${check.networkCount} 个网络。`);
      }
    }
  }
  const changes = report.unapproved;
  if ('pendingMaterial' in report && report.pendingMaterial?.length) {
    lines.push('', '## 需要补充证据的换料', '', ...report.pendingMaterial.map(row =>
      `- ${cell(row.before)} 的 BOM 料号 ${cell(row.oldMaterial?.supplierPart)} → ${cell(row.newMaterial?.supplierPart)}`));
  }
  if (changes) {
    lines.push('', '## 需求未覆盖的变更', '',
      `- 位号变更 ${changes.renumbered.length} 处，物料身份变更 ${changes.material.length} 处，标称值变更 ${changes.values.length} 处。`,
      `- 连线端点组移除 ${changes.connectivity.removed.length} 组，新增 ${changes.connectivity.added.length} 组。`);
    for (const row of changes.renumbered) lines.push(`- 位号 ${cell(row.before)} → ${cell(row.after)}`);
    for (const row of changes.material) lines.push(`- ${cell(row.before)} → ${cell(row.after)} 的 BOM 料号 ${cell(row.oldMaterial?.supplierPart)} → ${cell(row.newMaterial?.supplierPart)}`);
    for (const row of changes.values) lines.push(`- ${cell(row.before)} → ${cell(row.after)} 的标称值 ${cell(row.oldValue)} → ${cell(row.newValue)}（${row.source === 'schematic' ? '原理图' : 'BOM 显示值'}）`);
    for (const pins of changes.connectivity.removed) lines.push(`- 基准连线 ${cell(pins.join('、'))}`);
    for (const pins of changes.connectivity.added) lines.push(`- 新版连线 ${cell(toRevision(pins).join('、'))}`);
  }
  return lines.join('\n') + '\n';
}
