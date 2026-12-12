type NominalMetrics = {
  status: string; nominalHz?: number; breathingPeriodSeconds?: number; pwmCarrierHz?: number;
  ledSeriesResistanceOhms?: number; assumptions?: string[];
};
type RevisionEvidence = {
  pcbPreservation?: { status: string; copperCount: number; viaCount: number; addedCopper?: unknown[]; addedVias?: unknown[] };
  baselinePcbInspection?: { ratlines?: number; drc?: number };
  metrics?: { before: NominalMetrics; after: NominalMetrics };
  breathingMetrics?: { before: NominalMetrics; after: NominalMetrics };
};
type PcbEvidence = {
  reopenedInspection?: { ratlines?: { total?: number }; drc?: { totalCount?: number } };
  manufacturing?: { status: string; files?: { name: string }[] };
};
type ComparisonRow = { label: string; before: string; after: string; changes: string };

export function revisionComparison(result: RevisionEvidence, pcb: PcbEvidence, current: boolean) {
  const layout = result.pcbPreservation;
  if (layout?.status !== 'pass') return undefined;
  const addedCopper = layout.addedCopper?.length ?? 0;
  const addedVias = layout.addedVias?.length ?? 0;
  const oldCopper = layout.copperCount - addedCopper, oldVias = layout.viaCount - addedVias;
  const count = (value?: number) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? String(value) : '未记录';
  const drillCount = pcb.manufacturing?.files?.filter(file => /\.drl$/i.test(file.name)).length;
  const manufacturing = pcb.manufacturing?.status !== 'pass' ? '待核对'
    : drillCount === undefined ? '已核对' : `已核对 · ${drillCount} 份钻孔文件`;
  const routingChanges = (retained: number, added: number) => Number.isInteger(retained) && retained >= 0
    ? `保留 ${retained}，新增 ${added}` : '';
  const rows: ComparisonRow[] = [
    { label: '铜线（段）', before: count(oldCopper), after: count(layout.copperCount), changes: routingChanges(oldCopper, addedCopper) },
    { label: '过孔（个）', before: count(oldVias), after: count(layout.viaCount), changes: routingChanges(oldVias, addedVias) },
    { label: 'DRC 违规', before: count(result.baselinePcbInspection?.drc), after: count(pcb.reopenedInspection?.drc?.totalCount), changes: '' },
    { label: '飞线', before: count(result.baselinePcbInspection?.ratlines), after: count(pcb.reopenedInspection?.ratlines?.total), changes: '' },
    { label: '制造文件', before: '未记录', after: manufacturing, changes: '' },
  ];
  const assumptions = new Set<string>();
  function addMetrics(pair: { before: NominalMetrics; after: NominalMetrics } | undefined,
      measures: { key: keyof NominalMetrics; label: string; digits: number; unit: string }[]) {
    if (pair?.before.status !== 'calculated' || pair.after.status !== 'calculated') return;
    for (const { key, label, digits, unit } of measures) {
      const before = pair.before[key], after = pair.after[key];
      if (typeof before === 'number' && Number.isFinite(before) && typeof after === 'number' && Number.isFinite(after)) {
        rows.push({ label, before: before.toFixed(digits) + ' ' + unit, after: after.toFixed(digits) + ' ' + unit, changes: '名义计算' });
      }
    }
    for (const note of pair.after.assumptions ?? []) assumptions.add(note);
  }
  addMetrics(result.metrics, [{ key: 'nominalHz', label: 'RC 截止频率', digits: 2, unit: 'Hz' }]);
  addMetrics(result.breathingMetrics, [
    { key: 'breathingPeriodSeconds', label: '呼吸周期', digits: 2, unit: 's' },
    { key: 'pwmCarrierHz', label: '载波频率', digits: 1, unit: 'Hz' },
    { key: 'ledSeriesResistanceOhms', label: 'LED 串联电阻', digits: 0, unit: 'Ω' },
  ]);
  return { status: current ? 'verified' : 'saved', rows, assumptions: [...assumptions] };
}
