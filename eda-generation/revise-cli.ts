import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { openLceda, runLceda, waitForLcedaProject } from '../eda-acceptance/lceda.ts';
import { compareBom, readBom } from '../eda-acceptance/exports.ts';
import { parseCircuit, readNoConnectCode, verifyNoConnect, verifySchematic } from './circuit.ts';
import { deviceQuery } from './device-query.ts';
import { parseRevision, revisionPlan, verifySchematicRevision } from './revision.ts';
import type { SchematicPart } from './revision.ts';
import { pcbSnapshotCode, verifyPreservation } from './pcb-preservation.ts';
import type { PcbSnapshot } from './pcb-preservation.ts';
import { parseElectricalValue, rcMetrics } from './rc-metrics.ts';
import { breathingMetrics } from './examples/breathing-metrics.ts';
import { exportSchematicPreviewCode } from './schematic-preview.ts';
import type { PartSpecification } from './rc-metrics.ts';
import { parseArgs } from 'node:util';
import { baselineFingerprint } from './revision-review.ts';

class VerificationFailure extends Error {}

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: { 'baseline-digest': { type: 'string' }, visible: { type: 'boolean' } } });
const [sourceArg, requestArg, runArg, ...extra] = positionals;
if (!sourceArg || !requestArg || extra.length) throw Error('用法：revise-cli.ts <基准案例目录> <改版请求.json> [新输出目录]');
const source = resolve(sourceArg), run = resolve(runArg ?? 'eda-generation/runs/revision-' + Date.now());
const baselineContents = readFileSync(join(source, 'circuit.json'));
const baseline = parseCircuit(JSON.parse(baselineContents.toString('utf8')));
const request = parseRevision(JSON.parse(readFileSync(resolve(requestArg), 'utf8')), baseline);
const plan = revisionPlan(baseline, request);
const indices = readdirSync(join(source, 'project')).filter(file => file.endsWith('.eprj3'));
if (indices.length !== 1) throw Error('基准案例须包含唯一 project/*.eprj3');
const evidence: Record<string, unknown> = { source, startedAt: new Date().toISOString(), request,
  locks: ['schematic identities and pin geometry', 'existing endpoints', 'PCB component identities and placement', 'copper', 'vias', 'outline'] };
let initialized = false, session: string | undefined;
const save = (name: string, value: unknown) => writeFileSync(join(run, name), JSON.stringify(value, null, 2) + '\n');
const invoke = (step: string, code: string) => {
  console.log(step);
  return runLceda('invoke', '--session', session!, '--ext-uuid', 'eda', '--code', code);
};
const close = () => {
  if (session) { runLceda('session', 'close', '--session', session, '--destroy'); session = undefined; }
};

async function main() {
  if (baseline.questions.length) throw Error('基准计划尚有待确认问题');
  mkdirSync(dirname(run), { recursive: true });
  mkdirSync(run);
  initialized = true;
  save('request.json', request); save('circuit.json', plan);
  cpSync(join(source, 'project'), join(run, 'project'), { recursive: true, errorOnExist: true, force: false });
  if (values['baseline-digest'] && baselineFingerprint(run, baselineContents).digest !== values['baseline-digest'])
    throw new VerificationFailure('执行副本与已确认的基准工程不符，请重新规划');
  const projectPath = join(run, 'project', indices[0]);
  const profile = JSON.parse(readFileSync(projectPath, 'utf8')).profile;
  const sheets = Object.keys(profile?.sheets ?? {});
  const pcbs = Object.keys(profile?.pcbs ?? {});
  if (sheets.length !== 1 || pcbs.length !== 1) throw Error('当前改版要求单板和单张原理图');
  async function open() {
    const opened = openLceda(projectPath, values.visible);
    session = opened.sessionId;
    if (!session) throw Error('无法创建本次改版会话');
    if (typeof opened.path !== 'string' || resolve(opened.path) !== resolve(projectPath)) throw Error('嘉立创打开的路径与改版副本不同');
    const step = '等待工作区加载并核对工程树';
    console.log(step);
    type Project = { uuid?: string; data?: { pcb?: { uuid: string }; schematic?: { page?: { uuid: string }[] } }[] };
    await waitForLcedaProject<Project>(session, project => {
      const boards = project.data?.map(board => ({ pcb: board.pcb?.uuid, pages: board.schematic?.page?.map(page => page.uuid) }));
      save('last-open.json', { projectId: project.uuid, boards });
      return !!boards?.some(board => board.pcb === pcbs[0] && board.pages?.includes(sheets[0]));
    }, step);
    const tab = invoke('打开原理图', `return await eda.dmt_EditorControl.openDocument(${JSON.stringify(sheets[0])});`);
    if (typeof tab !== 'string' || !tab) throw Error('原理图页打开失败：' + JSON.stringify(tab));
    invoke('等待原理图画布就绪', `return await eda.dmt_EditorControl.waitForDocumentReady(${JSON.stringify(tab)});`);
    return tab;
  }
  await open();
  const target = invoke('确定改版目标', `
    const p=await eda.dmt_Project.getCurrentProjectInfo();
    const b=p?.data?.find(d=>d.schematic&&d.pcb);
    if(!b)throw Error('没有取得目标板');
    return {projectId:p.uuid,schematicName:b.schematic.name,pageName:b.schematic.page[0].name,pcb:b.pcb.uuid};
  `) as { projectId: string; schematicName: string; pageName: string; pcb: string };
  const identity = { projectId: target.projectId, schematicName: target.schematicName, pageName: target.pageName };
  const partsCode = (refs: string[]) => `
    const result=[];
    for(const ref of ${JSON.stringify(refs)}){
      const part=await eda.sch_SourcePrimitiveComponent.get({...${JSON.stringify(identity)},designator:ref});
      if(!part.ok)throw Error(JSON.stringify(part.error));
      result.push(part.value);
    }
    return result;
  `;
  const exportCode = `
    const net=await eda.sch_ManufactureData.getNetlistFile('revision','Protel2');
    const bom=await eda.sch_ManufactureData.getBomFile('BOM','csv');
    if(!net||!bom)throw Error('改版导出失败');
    return {netlist:await net.text(),bom:await bom.text()};
  `;
  const beforeParts = invoke('记录原理图器件身份和引脚', partsCode(baseline.components.map(part => part.ref))) as SchematicPart[];
  const original = invoke('读取基准网表和 BOM', exportCode) as { netlist: string; bom: string };
  save('schematic-before.json', beforeParts); save('exports-before.json', original);
  if (verifySchematic(baseline, original.netlist).status !== 'pass') throw new VerificationFailure('基准工程实际网表与计划不符');
  if (baseline.noConnect?.length && verifyNoConnect(baseline,
      invoke('核对基准非连接标记', readNoConnectCode) as string[]).status !== 'pass')
    throw new VerificationFailure('基准工程非连接标记与计划不符');
  const originalBom = readBom(original.bom);
  if (originalBom.size !== baseline.components.length || baseline.components.some(part =>
    originalBom.get(part.ref)?.supplierPart !== part.lcsc || originalBom.get(part.ref)?.supplier !== 'LCSC'))
    throw new VerificationFailure('基准 BOM 物料与计划不符');
  invoke('打开原 PCB', `
    const tab=await eda.dmt_EditorControl.openDocument(${JSON.stringify(target.pcb)});
    await eda.dmt_EditorControl.waitForDocumentReady(tab);return tab;
  `);
  const originalPcb = invoke('记录改版前所有锁定 PCB 图元', pcbSnapshotCode) as PcbSnapshot;
  save('pcb-before.json', originalPcb);
  try {
    evidence.baselinePcbInspection = invoke('读取改版前 PCB 飞线和 DRC', `
      const ratlines=await eda.pcb_Document.getRatlines({limit:1});
      const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true});
      return { ratlines:ratlines.total,drc:drc.totalCount };
    `);
  } catch (error) {
    evidence.baselinePcbInspection = { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
  invoke('返回原理图', `return await eda.dmt_EditorControl.openDocument(${JSON.stringify(sheets[0])});`);
  type LibraryDevice = { libraryUuid: string; device: { name: string; otherProperty: Record<string, string>; footprint: { name: string } } };
  const catalog = new Map<string, LibraryDevice>();
  for (const lcsc of new Set([...baseline.components, ...plan.components].map(part => part.lcsc))) {
    catalog.set(lcsc, invoke('精确查询商品 ' + lcsc, `return ${deviceQuery(lcsc)};`) as LibraryDevice);
  }
  save('catalog.json', { fetchedAt: new Date().toISOString(), source: 'eda.lib_Device exact Supplier Part query', parts: Object.fromEntries(catalog) });
  const specifications = (components: typeof plan.components): PartSpecification[] => components.map(part => {
    const device = catalog.get(part.lcsc)!.device;
    return { ref: part.ref, lcsc: part.lcsc, value: device.otherProperty.Value ?? '',
      tolerance: device.otherProperty.Tolerance ?? '', manufacturerPart: device.otherProperty['Manufacturer Part'], footprint: device.footprint.name };
  });
  for (const change of request.replacements) {
    const part = beforeParts.find(part => part.designator === change.ref)!;
    const selected = catalog.get(change.lcsc)!;
    if (selected.device.otherProperty.Value !== change.expectedValue) throw new VerificationFailure(change.ref + ' 器件库规格与请求预期值不同');
    evidence.currentStep = 'replace ' + change.ref;
    save('result.json', evidence);
    const result = invoke('替换 ' + change.ref + '，保持身份和引脚几何', `
      const result=await eda.sch_SourcePrimitiveComponent.replace({
        ...${JSON.stringify(identity)},primitiveId:${JSON.stringify(part.primitiveId)},
        libraryUuid:${JSON.stringify(selected.libraryUuid)},name:${JSON.stringify(selected.device.name)}});
      if(!result.ok)throw Error(JSON.stringify(result.error));return result.value;
    `);
    save('replace-' + change.ref + '.json', result);
  }
  if (request.addition) {
    const { ref, lcsc, schematic, connections } = request.addition;
    const selected = catalog.get(lcsc)!;
    evidence.currentStep = 'add ' + ref;
    save('result.json', evidence);
    const result = invoke('新增 ' + ref + ' 并接入指定网络', `
      const identity=${JSON.stringify(identity)};
      const part=await eda.sch_SourcePrimitiveComponent.add({ ...identity,
        libraryUuid:${JSON.stringify(selected.libraryUuid)},name:${JSON.stringify(selected.device.name)},
        designator:${JSON.stringify(ref)},...${JSON.stringify(schematic)} });
      if(!part.ok)throw Error(JSON.stringify(part.error));
      const geometry=await eda.sch_SourcePin.getGeometry({...identity,primitiveId:part.value.primitiveId});
      if(!geometry.ok)throw Error(JSON.stringify(geometry.error));
      const connections=new Map(${JSON.stringify(connections.map(item => [item.pin, item.net]))});
      const numbers=geometry.value.map(pin=>pin.pinNumber);
      if(numbers.length!==connections.size || new Set(numbers).size!==numbers.length || numbers.some(number=>!connections.has(number)))
        throw Error('新增器件实际引脚与请求定义不同');
      const segments=[];
      for(const pin of geometry.value){
        const net=connections.get(pin.pinNumber);
        const offset={left:[-30,0],right:[30,0],top:[0,30],bottom:[0,-30]}[pin.side];
        if(!offset)throw Error('未知引脚方向 '+pin.side);
        const x=pin.x+offset[0],y=pin.y+offset[1];
        const wire=await eda.sch_SourcePrimitiveWire.add({...identity,net,line:[pin.x,pin.y,x,y]});
        if(!wire.ok)throw Error(JSON.stringify(wire.error));
        const label=await eda.sch_SourcePrimitiveAttribute.addNetLabel({...identity,net,x,y,rotation:0});
        if(!label.ok)throw Error(JSON.stringify(label.error));
        segments.push({pin:pin.pinNumber,net,wire:wire.value,label:label.value});
      }
      return {part:part.value,segments};
    `);
    save('add-' + ref + '.json', result);
  }
  invoke('等待改版原理图落盘', `
    const saved=await eda.sch_SourceDocument.waitForPersistReady({projectId:${JSON.stringify(target.projectId)},timeoutMs:15000});
    if(!saved.ok)throw Error(JSON.stringify(saved.error));await eda.sch_Document.save();return saved;
  `);
  close(); const tab = await open();
  const afterParts = invoke('重开后核对原理图身份和引脚', partsCode(plan.components.map(part => part.ref))) as SchematicPart[];
  const revised = invoke('导出改版网表和 BOM', exportCode) as { netlist: string; bom: string };
  const erc = invoke('执行改版电气检查', 'return await eda.sch_Drc.check(true,false,true);') as { type: string }[];
  if (!Array.isArray(erc)) throw Error('电气检查没有返回明细');
  save('schematic-after.json', afterParts); save('exports-after.json', revised);
  writeFileSync(join(run, 'schematic.net'), revised.netlist); writeFileSync(join(run, 'bom.tsv'), revised.bom);
  evidence.schematicPreservation = verifySchematicRevision(beforeParts, afterParts, request);
  evidence.netlistVerification = verifySchematic(plan, revised.netlist);
  if (plan.noConnect?.length) {
    const noConnect = verifyNoConnect(plan, invoke('复验非连接标记', readNoConnectCode) as string[]);
    evidence.noConnectVerification = noConnect;
    if (noConnect.status !== 'pass') throw new VerificationFailure('改版改变了原有非连接标记');
  }
  evidence.erc = erc;
  const newBom = readBom(revised.bom), specs = specifications(plan.components);
  evidence.bomVerification = { status: newBom.size === plan.components.length && specs.every(spec => {
    const actual = newBom.get(spec.ref);
    return actual?.supplier === 'LCSC' && actual.supplierPart === spec.lcsc && actual.manufacturerPart === spec.manufacturerPart &&
      actual.footprint === spec.footprint && actual.displayedValue === spec.value;
  }) ? 'pass' : 'fail' };
  if (request.rcLowPass) evidence.metrics = {
    before: rcMetrics(original.netlist, original.bom, specifications(baseline.components), request.rcLowPass),
    after: rcMetrics(revised.netlist, revised.bom, specs, request.rcLowPass),
  };
  for (const key of ['schematicPreservation', 'netlistVerification', 'bomVerification']) {
    if ((evidence[key] as { status: string }).status !== 'pass') throw new VerificationFailure(key + ' 未通过，保留改版草稿');
  }
  if (erc.length) {
    evidence.status = erc.some(issue => ['error', 'fatalError'].includes(issue.type)) ? 'fail' : 'indeterminate';
    process.exitCode = evidence.status === 'fail' ? 2 : 3;
    return;
  }
  const image = invoke('导出已保存改版原理图的 PNG', exportSchematicPreviewCode) as string;
  writeFileSync(join(run, 'schematic.png'), Buffer.from(image, 'base64'));
  close();
  save('result.json', evidence);
  const routed = spawnSync(process.execPath, [fileURLToPath(new URL('./route-cli.ts', import.meta.url)),
    join(run, 'pcb'), '--source', join(run, 'project'), '--circuit', join(run, 'circuit.json'), '--preserve',
    ...(request.replacements.length ? ['--replace-refs', request.replacements.map(part => part.ref).join(',')] : []),
    ...(request.addition ? ['--add-ref', request.addition.ref] : []), ...(values.visible ? ['--visible'] : [])],
    { stdio: 'inherit', windowsHide: true, timeout: 600000 });
  if (routed.error) throw routed.error;
  evidence.routingExitCode = routed.status;
  if (routed.status !== 0) {
    const report = join(run, 'pcb', 'result.json');
    const reason = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).error : undefined;
    const message = reason ?? 'PCB 增量同步或检查失败，查看 pcb/result.json';
    if (routed.status === 2) throw new VerificationFailure(message);
    throw Error(message);
  }
  const finalPcb = JSON.parse(readFileSync(join(run, 'pcb', 'pcb-after.json'), 'utf8')) as PcbSnapshot;
  evidence.pcbPreservation = verifyPreservation(originalPcb, finalPcb, request.replacements.map(part => part.ref),
    request.addition ? { ref: request.addition.ref, nets: request.addition.connections.map(item => item.net) } : undefined);
  const pcbBomText = readFileSync(join(run, 'pcb', 'bom.tsv'), 'utf8');
  const pcbBom = readBom(pcbBomText);
  evidence.pcbBomVerification = compareBom(newBom, pcbBom);
  const metrics = evidence.metrics as { before: { status: string }; after: { status: string } } | undefined;
  if (baseline.name === 'usb-c-555-breathing') {
    const resistances = (parts: PartSpecification[]) => Object.fromEntries(['R6', 'R7', 'R8'].map(ref => [
      ref, parseElectricalValue(parts.find(part => part.ref === ref)?.value ?? '', 'R') ?? NaN,
    ]));
    const addedPins = new Map<string, string[]>();
    for (const { pin, net } of request.addition?.connections ?? []) {
      addedPins.set(net, [...(addedPins.get(net) ?? []), request.addition!.ref + '-' + pin]);
    }
    const pcbResult = JSON.parse(readFileSync(join(run, 'pcb', 'result.json'), 'utf8'));
    evidence.breathingMetrics = {
      before: breathingMetrics(original.netlist, original.bom, { resistances: resistances(specifications(baseline.components)) }),
      after: breathingMetrics(pcbResult.reopenedInspection.netlist, pcbBomText, { resistances: resistances(specs), addedPins }),
    };
  }
  const breathing = evidence.breathingMetrics as { before: ReturnType<typeof breathingMetrics>; after: ReturnType<typeof breathingMetrics> } | undefined;
  evidence.status = (evidence.pcbPreservation as { status: string }).status !== 'pass' ||
    (evidence.pcbBomVerification as { status: string }).status !== 'pass' ? 'fail'
    : [metrics, breathing].some(pair => pair && (pair.before.status !== 'calculated' || pair.after.status !== 'calculated'))
      ? 'indeterminate' : 'pass';
  evidence.finalProject = join(run, 'pcb', 'project');
  process.exitCode = evidence.status === 'pass' ? 0 : evidence.status === 'fail' ? 2 : 3;
  console.log('增量改版结果 ' + join(run, 'result.json'));
}

main().catch(error => {
  evidence.status = error instanceof VerificationFailure ? 'fail' : 'error';
  evidence.error = error instanceof Error ? error.message : String(error);
  console.error(evidence.error); process.exitCode = error instanceof VerificationFailure ? 2 : 1;
}).finally(() => {
  try { close(); } finally {
    evidence.finishedAt = new Date().toISOString();
    if (initialized) {
      save('result.json', evidence);
      const lines = ['# 工程增量改版记录', '', '状态 ' + evidence.status, '',
        '原始改版需求：', '', ...request.requirement.split(/\r?\n/).map(line => '> ' + line), '',
        '程序核对：', '', ...['schematicPreservation', 'netlistVerification', 'bomVerification', 'pcbPreservation', 'pcbBomVerification']
          .map(key => '- ' + key + '：' + ((evidence[key] as { status?: string } | undefined)?.status ?? '未执行')), '',
        '详细结论、实际器件规格、计算假设和新旧图元 ID 见 [result.json](result.json)。', '',
        'PCB 检查与制造导出见 [pcb/result.json](pcb/result.json)，最终可编辑工程位于 pcb/project。', '',
        request.addition ? `新增 ${request.addition.ref}，允许在指定网络增加端点和铜线。原有器件与走线按改版前快照逐项复验。`
          : '按请求替换料号，并复验连接与已有铜线。'];
      if (evidence.error) lines.push('', '停止原因：' + evidence.error);
      const comparison = evidence.breathingMetrics as { before: ReturnType<typeof breathingMetrics>; after: ReturnType<typeof breathingMetrics> } | undefined;
      if (comparison?.before.status === 'calculated' && comparison.after.status === 'calculated') {
        const { before, after } = comparison;
        lines.push('', '## 555 名义参数', '',
          '| 参数 | 改版前 | 改版后 |', '| --- | ---: | ---: |',
          `| 呼吸周期 | ${before.breathingPeriodSeconds.toFixed(2)} s | ${after.breathingPeriodSeconds.toFixed(2)} s |`,
          `| 载波频率 | ${before.pwmCarrierHz.toFixed(1)} Hz | ${after.pwmCarrierHz.toFixed(1)} Hz |`,
          `| LED 串联电阻 | ${before.ledSeriesResistanceOhms} Ω | ${after.ledSeriesResistanceOhms} Ω |`,
          '', ...after.assumptions.map(assumption => '- ' + assumption));
      } else if (comparison) lines.push('', '555 名义参数待核对。未通过的检查见 result.json。');
      writeFileSync(join(run, 'report.md'), lines.join('\n') + '\n');
    }
  }
});
