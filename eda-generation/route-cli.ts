import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openLceda, runLceda, cleanupLceda, waitForLcedaProject } from '../eda-acceptance/lceda.ts';
import { verifyRouting, verifyRoutingWidths } from './verify-routing.ts';
import { pcbDrillRequirements, verifyManufacturing } from './verify-manufacturing.ts';
import type { Inspection } from './verify-routing.ts';
import { parseCircuit, verifySchematic } from './circuit.ts';
import { readNetlist } from '../eda-acceptance/exports.ts';
import { pcbSnapshotCode, verifyLockedPlacement, verifyPreservation } from './pcb-preservation.ts';
import type { PcbSnapshot } from './pcb-preservation.ts';

class VerificationFailure extends Error {}

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: { source: { type: 'string' }, circuit: { type: 'string' }, preserve: { type: 'boolean' },
    'replace-refs': { type: 'string' }, 'add-ref': { type: 'string' }, visible: { type: 'boolean' } } });
if (values.preserve && !values.circuit) throw Error('保留模式须提供电路定义');
const replacementRefs = values['replace-refs']?.split(',') ?? [];
if (replacementRefs.length && (!values.preserve || replacementRefs.some(ref => !/^[A-Z]+[0-9]+$/.test(ref))))
  throw Error('获准重建的位号须用于保留模式，且为有效位号列表');
if (positionals.length > 1) throw Error('只可指定一个输出目录');
const fixtures = values.source ? resolve(values.source)
  : fileURLToPath(new URL('../eda-cli-validation/catalog-mismatch/projects/corrected/', import.meta.url));
const indices = readdirSync(fixtures).filter(file => file.endsWith('.eprj3'));
if (indices.length !== 1) throw Error('源工程目录应有且仅有一个 .eprj3 索引');
const sourceFile = indices[0];
const circuit = values.circuit ? parseCircuit(JSON.parse(readFileSync(resolve(values.circuit), 'utf8'))) : undefined;
if (circuit?.questions.length) throw Error('电路定义还有待确认问题');
if (replacementRefs.some(ref => !circuit?.components.some(part => part.ref === ref))) throw Error('获准重建的位号不在电路定义中');
const addition = values['add-ref'] ? { ref: values['add-ref'], nets: circuit?.nets.filter(net =>
  net.pins.some(pin => pin.startsWith(values['add-ref'] + '.'))).map(net => net.name) ?? [] } : undefined;
if (addition && (!values.preserve || !addition.nets.length || replacementRefs.includes(addition.ref)))
  throw Error('新增器件须在保留模式下指定真实位号和连接');
const run = resolve(positionals[0] ?? fileURLToPath(new URL('./runs/pcb-' + Date.now(), import.meta.url)));
const placement = circuit ? Object.fromEntries(circuit.components.map(component => [component.ref, {
  x: component.pcb.xMm / 0.0254, y: -component.pcb.yMm / 0.0254, rotation: component.pcb.rotation,
}])) : {
  P1: { x: 200, y: -250, rotation: 0 },
  P2: { x: 950, y: -250, rotation: 0 },
  P3: { x: 200, y: -700, rotation: 0 },
  C2: { x: 850, y: -700, rotation: 0 },
};
const board = circuit ? { width: circuit.board.widthMm / 0.0254, height: circuit.board.heightMm / 0.0254 }
  : { width: 1200, height: 1000 };
const evidence: Record<string, unknown> = { source: fixtures, run, startedAt: new Date().toISOString() };
let session: string | undefined;
let initialized = false;
let activeJob: string | undefined;
const inspectionCode = `
  await eda.pcb_Document.save();
  const copper=(await eda.pcb_PrimitiveLine.getAll()).filter(p=>[1,2].includes(p.getState_Layer()));
  const vias=await eda.pcb_PrimitiveVia.getAll();
  const ratlines=await eda.pcb_Document.getRatlines({limit:200});
  const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true});
  const f=await eda.pcb_ManufactureData.getNetlistFile('pcb','Protel2');
  if(!f)throw Error('PCB 网表导出失败');
  return {copper:copper.map(p=>({id:p.getState_PrimitiveId(),net:p.getState_Net(),layer:p.getState_Layer(),width:p.getState_LineWidth()})),
    viaCount:vias.length,ratlines,drc,netlist:await f.text()};
`;

function save(name: string, value: unknown) {
  writeFileSync(join(run, name), JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function invoke(step: string, code: string) {
  process.stdout.write(step + '\n');
  return runLceda('invoke', '--session', session!, '--ext-uuid', 'eda', '--code', code);
}

type ProjectBoard = { pcb: { uuid: string }; schematic: { uuid: string } };

async function openProject(step: string) {
  const path = join(run, 'project', sourceFile);
  const opened = openLceda(path.replaceAll('\\', '/'), values.visible);
  session = opened.sessionId;
  if (!session || !opened.path || resolve(opened.path) !== path) throw Error('嘉立创未打开本次 PCB 副本');
  const index = JSON.parse(readFileSync(path, 'utf8'));
  const pcbIds = new Set(Object.keys(index.profile?.pcbs ?? {}));
  if (!pcbIds.size) throw Error('PCB 索引为空');
  const matches = (project: { data?: ProjectBoard[] }) =>
    project.data?.find(board => pcbIds.has(board.pcb?.uuid) && board.schematic?.uuid);
  console.log(step);
  const project = await waitForLcedaProject<{ data?: ProjectBoard[] }>(session, info => !!matches(info), step);
  save('project-info.json', project);
  return matches(project)!;
}

async function main() {
  mkdirSync(dirname(run), { recursive: true });
  mkdirSync(run, { recursive: false });
  initialized = true;
  cpSync(fixtures, join(run, 'project'), { recursive: true, errorOnExist: true, force: false });
  const project = await openProject('等待工程加载');
  const pcb = project.pcb.uuid;
  const schematic = project.schematic.uuid;
  const page = invoke('读取原理图', 'return (await eda.dmt_Schematic.getAllSchematicPagesInfo())[0];') as { uuid: string };
  invoke('激活原理图', `return await eda.dmt_EditorControl.openDocument(${JSON.stringify(page.uuid)});`);
  evidence.schematic = invoke('导出原理图网表', `
    const f=await eda.sch_ManufactureData.getNetlistFile('source','Protel2');
    if(!f)throw Error('网表导出失败');
    return await f.text();
  `);
  if (circuit) {
    const verification = verifySchematic(circuit, evidence.schematic as string);
    evidence.designVerification = verification;
    if (verification.status !== 'pass') throw new VerificationFailure('源工程网表与需求定义不同');
  }
  const netNames = readNetlist(evidence.schematic as string).map(net => net.name);
  invoke('激活 PCB', `
    const tab=await eda.dmt_EditorControl.openDocument(${JSON.stringify(pcb)});
    await eda.dmt_EditorControl.waitForDocumentReady(tab);
    return tab;
  `);
  const before = values.preserve ? invoke('记录原 PCB 图元与几何', pcbSnapshotCode) as PcbSnapshot : undefined;
  if (before) {
    save('pcb-before.json', before);
    const existing = addition ? { ...circuit!, components: circuit!.components.filter(part => part.ref !== addition.ref) } : circuit!;
    if (!verifyLockedPlacement(existing, before)) throw new VerificationFailure('现有 PCB 布局与锁定计划不符');
    if (!before.copper.length || !before.outlines.length) throw new VerificationFailure('保留模式要求已有铜线和板框');
  }
  const imported = invoke('从原理图导入器件与网络',
    `return await eda.pcb_Document.importChanges(${JSON.stringify(schematic)},true);`);
  if (imported !== true) throw new Error('原理图导入 PCB 失败');
  if (!values.preserve) evidence.placement = invoke('设置板框与器件布局', `
    // PCB document coordinates use mil.
    const width=${board.width}, height=${board.height};
    const polygon=eda.pcb_MathPolygon.createPolygon([0,0,'L',width,0,width,-height,0,-height,0,0]);
    await eda.pcb_PrimitivePolyline.create('',11,polygon,1,false);
    const components=await eda.pcb_PrimitiveComponent.getAll();
    const positions=${JSON.stringify(placement)};
    if(components.length!==Object.keys(positions).length)throw Error('导入器件数与布局不一致 '+components.length);
    for(const component of components){
      const ref=component.getState_Designator();
      if(!positions[ref])throw Error('未知位号 '+ref);
      await eda.pcb_PrimitiveComponent.modify(component,positions[ref]);
    }
    await eda.pcb_Document.save();
    return (await eda.pcb_PrimitiveComponent.getAll()).map(p=>({
      designator:p.getState_Designator(), x:p.getState_X(), y:p.getState_Y(), rotation:p.getState_Rotation()
    }));
  `);
  if (values.preserve) {
    if (addition) invoke('仅放置新增 PCB 器件', `
      const ref=${JSON.stringify(addition.ref)};
      const matches=(await eda.pcb_PrimitiveComponent.getAll()).filter(part=>part.getState_Designator()===ref);
      if(matches.length!==1)throw Error('新增 PCB 器件未唯一导入 '+ref);
      await eda.pcb_PrimitiveComponent.modify(matches[0],${JSON.stringify(placement[addition.ref])});
      await eda.pcb_Document.save();
      return true;
    `);
    const afterImport = invoke('核对导入后的锁定 PCB', pcbSnapshotCode) as PcbSnapshot;
    save('pcb-after-import.json', afterImport);
    const preserved = verifyPreservation(before!, afterImport, replacementRefs, addition);
    evidence.importPreservation = preserved;
    if (preserved.status !== 'pass' || before!.copper.length !== afterImport.copper.length || before!.vias.length !== afterImport.vias.length ||
        !verifyLockedPlacement(circuit!, afterImport)) throw new VerificationFailure('导入后的 PCB 图元或新增器件位置与锁定计划不符');
    evidence.routing = { state: 'retained', reason: '按改版范围保留原有铜线，随后执行完整连接及 DRC 检查' };
  }
  if (!values.preserve || addition) {
  const selectedNets = addition?.nets ?? netNames;
  const classes = [...Map.groupBy(selectedNets, name => circuit?.nets.find(net => net.name === name)?.traceWidthMil ?? 10)]
    .map(([width, nets], index) => ({ name: 'tracks-' + index, width, nets }));
  const skipNets = netNames.filter(net => !selectedNets.includes(net));
  const engineConfig = { layers: [{ id: 1, dir: 'H' }, { id: 2, dir: 'V' }], classes, skipNets };
  const scope = addition ? { existingPrimitiveMode: 'keep' } : {};
  evidence.routingScope = { ...scope, engineConfig };
  const job = invoke('启动嘉立创自动布线', `
    return await eda.pcb_Document.startAutoRouting({...${JSON.stringify(scope)},optimization:2,
      engineConfig:${JSON.stringify(engineConfig)}});
  `) as { jobId: string };
  if (!job?.jobId) throw new Error('没有返回布线任务');
  activeJob = job.jobId;
  evidence.job = job;
  save('routing-started.json', evidence);
  let completed = false;
  for (let attempt = 0; attempt < 180; attempt++) {
    const status = invoke('查询布线进度', `return await eda.pcb_Document.getAutoJobStatus(${JSON.stringify(job.jobId)});`) as {
      state: string; progress?: number;
    };
    if (!status) throw new Error('布线任务不存在');
    evidence.routing = status;
    save('result.json', evidence);
    if (status.state === 'completed') { completed = true; break; }
    if (status.state === 'failed' || status.state === 'canceled') throw new Error('布线结束状态 '+JSON.stringify(status));
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!completed) {
    invoke('取消超时任务', `return await eda.pcb_Document.cancelAutoJob(${JSON.stringify(job.jobId)});`);
    throw new Error('布线超过等待上限，保留工程和任务证据');
  }
  activeJob = undefined;
  }
  const inspection = invoke('检查布线和 DRC', inspectionCode) as Inspection;
  evidence.inspection = inspection;
  evidence.verification = verifyRouting(evidence.schematic as string, inspection);
  save('result.json', evidence);
  runLceda('session', 'close', '--session', session, '--destroy');
  session = undefined;
  const reopened = await openProject('等待 PCB 副本重新打开');
  if (reopened.pcb.uuid !== pcb) throw Error('重新打开的 PCB 文档与本次布线记录不符');
  invoke('重新加载并激活 PCB', `
    const tab=await eda.dmt_EditorControl.openDocument(${JSON.stringify(pcb)});
    await eda.dmt_EditorControl.waitForDocumentReady(tab);
    return tab;
  `);
  const persisted = invoke('重新打开后核对铜线、网表和 DRC', inspectionCode) as Inspection;
  evidence.reopenedInspection = persisted;
  const verified = verifyRouting(evidence.schematic as string, persisted);
  evidence.reopenedVerification = verified;
  const widths = verifyRoutingWidths(circuit?.nets ?? [], persisted.copper);
  evidence.routingWidthVerification = widths;
  if (circuit) {
    const after = invoke('重开后检查布局、板框和布线图元', pcbSnapshotCode) as PcbSnapshot;
    save('pcb-after.json', after);
    evidence.placementVerified = verifyLockedPlacement(circuit!, after);
    if (before) {
      evidence.preservation = verifyPreservation(before, after, replacementRefs, addition);
      if (addition) evidence.addedRoutingVerified = after.copper.length > before.copper.length;
    } else {
      const expected = [0, 0, 'L', board.width, 0, board.width, -board.height, 0, -board.height, 0, 0];
      const actual = after.outlines[0]?.polygon;
      evidence.outlineCount = after.outlines.length;
      evidence.outlineVerified = after.outlines.length === 1 && Array.isArray(actual) && actual.length === expected.length &&
        expected.every((value, index) => typeof value === 'number' ? typeof actual[index] === 'number' &&
          Math.abs(actual[index] - value) < 1e-4 : actual[index] === value);
    }
  }
  const problems: string[] = [];
  if ((evidence.verification as { status: string }).status !== 'pass') problems.push('布线后的网表、连通性、铜线或 DRC 未通过');
  if (verified.status !== 'pass') problems.push('重开后 PCB 的网表、连通性、铜线或 DRC 未通过');
  if (widths.status !== 'pass') problems.push('重开后的网络线宽不符合计划');
  if (circuit && !evidence.placementVerified) problems.push('重开后的器件位置、层或朝向不符合计划');
  if (before && (evidence.preservation as { status: string }).status !== 'pass') problems.push('改版未保留锁定的 PCB 图元');
  if (circuit && !before && !evidence.outlineVerified)
    problems.push('重开后要求 1 个符合计划尺寸的板框，实际读到 ' + evidence.outlineCount + ' 个板框');
  if (addition && !evidence.addedRoutingVerified) problems.push('新增器件缺少预期的补线');
  evidence.status = problems.length ? 'fail' : 'pass';
  if (problems.length) evidence.error = problems.join('。');
  if (evidence.status === 'pass') {
    const artifacts = invoke('导出制造资料和 PCB 预览', `
      async function encoded(file){
        if(!file)throw Error('导出文件为空');
        const bytes=new Uint8Array(await file.arrayBuffer());
        const chunks=[];
        for(let offset=0;offset<bytes.length;offset+=8192)
          chunks.push(String.fromCharCode(...bytes.subarray(offset,offset+8192)));
        return btoa(chunks.join(''));
      }
      const gerber=await eda.pcb_ManufactureData.getGerberFile('pcb-smoke');
      const bom=await eda.pcb_ManufactureData.getBomFile('BOM','csv');
      await eda.pcb_Document.zoomToBoardOutline();
      const image=await eda.dmt_EditorControl.getCurrentRenderedAreaImage();
      return {gerber:await encoded(gerber),bom:await bom.text(),image:await encoded(image)};
    `) as { gerber: string; bom: string; image: string };
    const gerber = Buffer.from(artifacts.gerber, 'base64');
    writeFileSync(join(run, 'gerber.zip'), gerber);
    writeFileSync(join(run, 'pcb.png'), Buffer.from(artifacts.image, 'base64'));
    writeFileSync(join(run, 'bom.tsv'), artifacts.bom, 'utf8');
    evidence.artifacts = ['gerber.zip', 'pcb.png', 'bom.tsv'];
    const pcbFolder = join(run, 'project', 'pcb');
    const boards = readdirSync(pcbFolder).filter(name => name.endsWith('.epcb2'));
    if (boards.length !== 1) throw Error('制造文件核对要求工程内有一块已保存的 PCB');
    const drill = pcbDrillRequirements(readFileSync(join(pcbFolder, boards[0]), 'utf8'), persisted.viaCount > 0);
    const manufacturing = verifyManufacturing(gerber, {
      ...drill, bottomCopper: drill.platedPads || drill.vias || persisted.copper.some(line => line.layer === 2),
    });
    evidence.manufacturing = manufacturing;
    if (manufacturing.status !== 'pass') {
      evidence.status = 'fail';
      evidence.error = '制造文件核对失败，' + manufacturing.issues.join('、');
    }
  }
  evidence.finishedAt = new Date().toISOString();
  save('result.json', evidence);
  process.exitCode = evidence.status === 'pass' ? 0 : 2;
  process.stdout.write('结果已保存 '+join(run, 'result.json')+'\n');
}

main().catch(error => {
  evidence.error = error instanceof Error ? error.message : String(error);
  evidence.status = error instanceof VerificationFailure ? 'fail' : 'error';
  if (initialized) save('result.json', evidence);
  console.error(evidence.error);
  process.exitCode = error instanceof VerificationFailure ? 2 : 1;
}).finally(() => {
  if (session) {
    if (activeJob) {
      try { evidence.cleanup = cleanupLceda('invoke', '--session', session, '--ext-uuid', 'eda', '--code',
        `return await eda.pcb_Document.cancelAutoJob(${JSON.stringify(activeJob)});`); }
      catch (error) { evidence.cleanupError = error instanceof Error ? error.message : String(error); }
      if (initialized) save('result.json', evidence);
    }
    try { runLceda('session', 'close', '--session', session, '--destroy'); }
    catch (error) { console.error(error); process.exitCode = 1; }
  }
});
