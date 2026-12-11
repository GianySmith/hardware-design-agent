import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { openLceda, runLceda, waitForLcedaProject } from '../eda-acceptance/lceda.ts';
import { parseCircuit, readNoConnectCode, verifyNoConnect, verifySchematic } from './circuit.ts';
import { compareBom, readBom } from '../eda-acceptance/exports.ts';
import { deviceQuery } from './device-query.ts';
import { baselineFingerprint } from './revision-review.ts';
import { planSchematicWiring, readSchematicWiringCode } from './schematic-wiring.ts';
import type { SchematicGeometry } from './schematic-wiring.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { resume: { type: 'string' }, output: { type: 'string' } } });
if (positionals.length > (values.resume ? 1 : 2)) throw Error('用法为 generate-cli.ts [电路定义] [新输出目录]，或 --resume <已有运行目录>');
if (values.output && !values.resume) throw Error('--output 用于指定恢复后的新目录');
const resumeFrom = values.resume ? resolve(values.resume) : undefined;
const run = resolve(values.output ?? resumeFrom ?? positionals[1] ?? fileURLToPath(new URL('./runs/generated-' + Date.now(), import.meta.url)));
if (values.output && resumeFrom) {
  const difference = relative(resumeFrom, run);
  if (difference === '' || !(difference === '..' || difference.startsWith('..' + sep) || isAbsolute(difference)))
    throw Error('恢复输出须使用原运行目录以外的新目录');
}
const planFile = positionals[0] ?? (resumeFrom ? join(resumeFrom, 'circuit.json') : 'eda-generation/examples/rc-filter.json');
const plan = parseCircuit(JSON.parse(readFileSync(resolve(planFile), 'utf8')));
let session: string | undefined;
const evidence: Record<string, unknown> = { startedAt: new Date().toISOString(), plan, ...(resumeFrom ? { resumedFrom: resumeFrom } : {}) };
let initialized = false;

function saveEvidence() {
  const temporary = join(run, 'result-' + process.pid + '.tmp');
  writeFileSync(temporary, JSON.stringify(evidence, null, 2) + '\n');
  renameSync(temporary, join(run, 'result.json'));
}

function invoke(step: string, code: string) {
  console.log(step);
  const target = ['--session', session!, '--ext-uuid', 'eda'];
  if (code.length < 16000) return runLceda('invoke', ...target, '--code', code);
  const script = join(run, 'editor-invocation.js');
  writeFileSync(script, code, 'utf8');
  return runLceda('invoke', ...target, '--code-file', script);
}

function close() {
  if (session) {
    runLceda('session', 'close', '--session', session, '--destroy');
    session = undefined;
  }
}

type ProjectInfo = {
  uuid: string;
  teamUuid: string;
  friendlyName: string;
  data: { pcb?: { uuid: string }; schematic?: { uuid: string; name: string; page: { name: string; uuid: string }[] } }[];
};

function waitForProject(step: string, matches: (project: ProjectInfo) => boolean) {
  console.log(step);
  return waitForLcedaProject(session!, matches, step);
}

async function createSkeleton() {
  const opened = openLceda();
  session = opened.sessionId;
  const name = plan.name + '-' + Date.now();
  const created = invoke('创建空工程',
    `return await eda.dmt_Project.createProject(${JSON.stringify(name)},${JSON.stringify(name)},undefined,undefined,'Generated from circuit definition');`) as string;
  if (typeof created !== 'string' || !created) throw Error('创建工程失败');
  evidence.createdProjectId = created;
  const openedProject = invoke('打开新工程', `return await eda.dmt_Project.openProject(${JSON.stringify(created)});`);
  if (openedProject !== true) throw Error('嘉立创未能打开本次创建的工程');
  const initial = await waitForProject('等待新工程打开', project => project.uuid === created);
  const hasBoard = (project: ProjectInfo) => !!project.data?.some(board => board.schematic?.page?.length && board.pcb);
  if (!hasBoard(initial)) {
    evidence.createdBoard = invoke('创建原理图和 PCB', `
      const boards=await eda.dmt_Board.getAllBoardsInfo();
      if(!Array.isArray(boards))throw Error('未能读取新工程板列表');
      if(boards.length)return boards[0].name;
      return await eda.dmt_Board.createBoard();
    `);
    if (typeof evidence.createdBoard !== 'string' || !evidence.createdBoard) throw Error('创建板失败');
  }
  const info = await waitForProject('等待新板的原理图和 PCB 就绪', project => project.uuid === created && hasBoard(project));
  const original = join(info.teamUuid, info.friendlyName);
  if (!existsSync(original) || !existsSync(join(original, name + '.eprj3'))) throw Error('无法定位新工程文件夹');
  evidence.createdProject = original;
  close();
  cpSync(original, join(run, 'project'), { recursive: true });
}

async function main() {
  if (resumeFrom) {
    const original = JSON.parse(readFileSync(join(resumeFrom, 'circuit.json'), 'utf8'));
    const record = JSON.parse(readFileSync(join(resumeFrom, 'result.json'), 'utf8'));
    if (record.status === 'pass') throw Error('该设计已经完成，可直接打开结果');
    if (!isDeepStrictEqual(original, plan) || !isDeepStrictEqual(record.plan, plan))
      throw Error('恢复时的电路定义与原运行记录不同');
  }
  if (!resumeFrom || values.output) {
    mkdirSync(dirname(run), { recursive: true });
    mkdirSync(run);
  }
  initialized = true;
  writeFileSync(join(run, 'circuit.json'), JSON.stringify(plan, null, 2) + '\n');
  saveEvidence();
  if (plan.questions.length) {
    evidence.status = 'indeterminate';
    process.exitCode = 3;
    return;
  }
  if (resumeFrom && values.output && existsSync(join(resumeFrom, 'project'))) {
    const sourceDefinition = readFileSync(join(resumeFrom, 'circuit.json'));
    const fingerprint = baselineFingerprint(resumeFrom, sourceDefinition).digest;
    cpSync(join(resumeFrom, 'project'), join(run, 'project'), { recursive: true, errorOnExist: true, force: false });
    if (baselineFingerprint(run, sourceDefinition).digest !== fingerprint || baselineFingerprint(resumeFrom).digest !== fingerprint)
      throw Error('复制期间原运行工程发生变化，未打开该副本');
    evidence.resumedProjectDigest = fingerprint;
  }
  if (!existsSync(join(run, 'project'))) await createSkeleton();
  const index = readdirSync(join(run, 'project')).filter(file => file.endsWith('.eprj3'));
  if (index.length !== 1) throw Error('本次运行应只有一个工程索引文件');
  const localProject = join(run, 'project', index[0]);
  const manifest = JSON.parse(readFileSync(localProject, 'utf8'));
  const sheets = Object.keys(manifest.profile?.sheets ?? {});
  const pcbs = Object.keys(manifest.profile?.pcbs ?? {});
  if (sheets.length !== 1 || pcbs.length !== 1) throw Error('生成器当前要求一张原理图页和一块 PCB');
  const targetBoard = (project: ProjectInfo) => project.data?.find(board =>
    board.pcb?.uuid === pcbs[0] && board.schematic?.page?.some(page => page.uuid === sheets[0]));
  async function openLocal() {
    const opened = openLceda(localProject);
    session = opened.sessionId;
    if (!session || !opened.path || resolve(opened.path) !== localProject) throw Error('嘉立创未打开本次工程副本');
    const project = await waitForProject('等待工作区工程就绪', info => !!targetBoard(info));
    const schematic = targetBoard(project)!.schematic!;
    const page = schematic.page.find(page => page.uuid === sheets[0])!;
    const tab = invoke('打开原理图页', `return await eda.dmt_EditorControl.openDocument(${JSON.stringify(page.uuid)});`);
    if (typeof tab !== 'string') throw Error('无法打开工作区原理图页');
    invoke('等待原理图画布加载', `return await eda.dmt_EditorControl.waitForDocumentReady(${JSON.stringify(tab)});`);
    return { projectId: project.uuid, schematicName: schematic.name, pageName: page.name, pageId: page.uuid, tab };
  }
  const target = await openLocal();
  const identity = { projectId: target.projectId, schematicName: target.schematicName, pageName: target.pageName };
  evidence.target = target;
  saveEvidence();
  const parts = [];
  for (const component of plan.components) {
    const part = invoke('从真实器件库放置 ' + component.ref, `
      const {libraryUuid:lib,device}=${deviceQuery(component.lcsc)};
      const existing=await eda.sch_SourcePrimitiveComponent.get({... ${JSON.stringify(identity)},designator:${JSON.stringify(component.ref)}});
      if(existing.ok){
        if(existing.value.properties?.['Supplier Part']!==${JSON.stringify(component.lcsc)})
          throw Error('已有位号的物料与定义不同 '+JSON.stringify(existing.value));
        const expected=${JSON.stringify(component.schematic)};
        const {x,y,rotation}=existing.value;
        if(![x,y,rotation].every(Number.isFinite)||Math.abs(x-expected.x)>0.001||Math.abs(y-expected.y)>0.001||
          ((rotation%360)+360)%360!==expected.rotation)throw Error('已有位号的位置或方向与定义不同 '+${JSON.stringify(component.ref)});
        if(existing.value.properties['Manufacturer Part']!==device.otherProperty['Manufacturer Part']){
          const replaced=await eda.sch_SourcePrimitiveComponent.replace({
            ...${JSON.stringify(identity)},primitiveId:existing.value.primitiveId,libraryUuid:lib,name:device.name});
          if(!replaced.ok)throw Error(JSON.stringify(replaced.error));
        }
        return {ref:${JSON.stringify(component.ref)},lcsc:${JSON.stringify(component.lcsc)},device,result:existing.value};
      }
      if(existing.error.code!=='PRIMITIVE_NOT_FOUND')throw Error(JSON.stringify(existing.error));
      const result=await eda.sch_SourcePrimitiveComponent.add({
        ...${JSON.stringify(identity)},libraryUuid:lib,name:device.name,
        designator:${JSON.stringify(component.ref)},...${JSON.stringify(component.schematic)}
      });
      if(!result.ok)throw Error(JSON.stringify(result.error));
      return {ref:${JSON.stringify(component.ref)},lcsc:${JSON.stringify(component.lcsc)},device,result:result.value};
    `);
    parts.push(part as { ref: string; lcsc: string; device: { otherProperty: Record<string, string>; footprint: { name: string } } });
  }
  evidence.parts = parts;
  const geometry = invoke('读取所有实际引脚几何', `
    const result=[];
    for(const ref of ${JSON.stringify(plan.components.map(component => component.ref))}){
      const part=await eda.sch_SourcePrimitiveComponent.get({... ${JSON.stringify(identity)},designator:ref});
      if(!part.ok)throw Error(JSON.stringify(part.error));
      const pins=await eda.sch_SourcePin.getGeometry({... ${JSON.stringify(identity)},primitiveId:part.value.primitiveId});
      if(!pins.ok)throw Error(JSON.stringify(pins.error));
      result.push({ref,part:part.value,pins:pins.value});
    }
    return result;
  `) as SchematicGeometry[];
  evidence.geometry = geometry;
  const existingNetlist = invoke('检查已保存的连接', `
    const file=await eda.sch_ManufactureData.getNetlistFile('current','Protel2');
    if(!file)throw Error('无法读取当前网表');
    return await file.text();
  `) as string;
  let alreadyConnected = false;
  try { alreadyConnected = verifySchematic(plan, existingNetlist).status === 'pass'; }
  catch { /* A new schematic has no network blocks before connections are added. */ }
  if (!alreadyConnected || resumeFrom) {
    const existing = invoke('读取已保存的导线与网络标签', readSchematicWiringCode) as Parameters<typeof planSchematicWiring>[2];
    const wiring = planSchematicWiring(plan, geometry, existing, !!resumeFrom);
    const applied = { reusedWires: wiring.reusedWires, reusedLabels: wiring.reusedLabels, newWires: 0, newLabels: 0 };
    evidence.wiring = applied;
    const batchSize = 8;
    for (let index = 0; index < wiring.steps.length; index += batchSize) {
      const batch = wiring.steps.slice(index, index + batchSize);
      invoke(`补齐原理图连接 ${index + 1}–${index + batch.length}/${wiring.steps.length}`, `
        const identity=${JSON.stringify(identity)};
        for(const {endpoint,net,line,needsWire} of ${JSON.stringify(batch)}){
          if(needsWire){
            const wire=await eda.sch_SourcePrimitiveWire.add({...identity,net,line});
            if(!wire.ok)throw Error(endpoint+' '+JSON.stringify(wire.error));
          }
          const [,,x,y]=line;
          const label=await eda.sch_SourcePrimitiveAttribute.addNetLabel({...identity,net,x,y,rotation:0});
          if(!label.ok)throw Error(endpoint+' '+JSON.stringify(label.error));
        }
        return true;
      `);
      applied.newWires += batch.filter(step => step.needsWire).length;
      applied.newLabels += batch.length;
      saveEvidence();
    }
  }
  if (plan.noConnect?.length) {
    evidence.noConnectWrites = invoke('设置明确指定的非连接标记', `
      const identity=${JSON.stringify(identity)};
      const requested=new Set(${JSON.stringify(plan.noConnect)});
      const geometry=${JSON.stringify(geometry)};
      const applied=[];
      for(const part of geometry)for(const pin of part.pins){
        const endpoint=part.ref+'.'+pin.pinNumber;
        if(!requested.has(endpoint))continue;
        const result=await eda.sch_SourcePin.setNoConnect({...identity,primitiveId:part.part.primitiveId,pinId:pin.pinId,noConnect:true});
        if(!result.ok)throw Error(JSON.stringify(result.error));
        applied.push(endpoint);
      }
      if(applied.length!==requested.size)throw Error('未能定位所有待设置非连接标记的引脚');
      return applied;
    `);
  }
  invoke('等待原理图保存', `
    const saved=await eda.sch_SourceDocument.waitForPersistReady({projectId:${JSON.stringify(target.projectId)},timeoutMs:15000});
    if(!saved.ok)throw Error(JSON.stringify(saved.error));
    await eda.sch_Document.save();
    return saved;
  `);
  close();
  const { tab } = await openLocal();
  evidence.renderedComponents = invoke('确认原理图画布已加载', `
    await eda.dmt_EditorControl.waitForDocumentReady(${JSON.stringify(tab)});
    const parts=(await eda.sch_PrimitiveComponent.getAll()).filter(part=>part.getState_Designator());
    if(parts.length!==${plan.components.length})throw Error('画布器件数量与电路定义不同');
    return parts.map(part=>({ref:part.getState_Designator(),x:part.getState_X(),y:part.getState_Y()}));
  `);
  if (plan.noConnect?.length) {
    const noConnect = verifyNoConnect(plan, invoke('核对已保存的非连接标记', readNoConnectCode) as string[]);
    evidence.noConnectVerification = noConnect;
    if (noConnect.status !== 'pass') throw Error('实际非连接标记与电路定义不同');
  }
  const exported = invoke('导出原理图及电气检查结果', `
    const netlist=await eda.sch_ManufactureData.getNetlistFile('schematic','Protel2');
    const bom=await eda.sch_ManufactureData.getBomFile('BOM','csv');
    if(!netlist||!bom)throw Error('原理图导出失败');
    const erc=await eda.sch_Drc.check(true,false,true);
    if(!Array.isArray(erc))throw Error('电气检查未返回明细');
    return {netlist:await netlist.text(),bom:await bom.text(),erc};
  `) as { netlist: string; bom: string; erc: { type?: string }[] };
  evidence.schematic = { netlist: exported.netlist, bom: exported.bom, erc: exported.erc };
  evidence.verification = verifySchematic(plan, exported.netlist);
  writeFileSync(join(run, 'schematic.net'), exported.netlist);
  writeFileSync(join(run, 'bom.tsv'), exported.bom);
  const schematicBom = readBom(exported.bom);
  const expectedBom = new Map(parts.map(({ ref, lcsc, device }) => [ref, {
    supplier: 'LCSC', supplierPart: lcsc, manufacturerPart: device.otherProperty['Manufacturer Part'].trim(),
    footprint: device.footprint.name.trim(), displayedValue: (device.otherProperty.Value ?? '').trim(),
  }]));
  const bomCheck = compareBom(expectedBom, schematicBom);
  evidence.bomVerification = bomCheck;
  if (bomCheck.status !== 'pass') throw Error('原理图 BOM 与已核实的器件规格不同');
  invoke('缩放实际原理图画布', `return await eda.dmt_EditorControl.zoomToAllPrimitives(${JSON.stringify(tab)});`);
  const image = invoke('导出实际原理图预览', `
    await new Promise(resolve=>setTimeout(resolve,600));
    const image=await eda.dmt_EditorControl.getCurrentRenderedAreaImage(${JSON.stringify(tab)});
    const bytes=new Uint8Array(await image.arrayBuffer()),chunks=[];
    for(let offset=0;offset<bytes.length;offset+=8192)
      chunks.push(String.fromCharCode(...bytes.subarray(offset,offset+8192)));
    return btoa(chunks.join(''));
  `) as string;
  writeFileSync(join(run, 'schematic.png'), Buffer.from(image, 'base64'));
  if ((evidence.verification as { status: string }).status !== 'pass') throw Error('实际网表与电路定义不同');
  const erc = {
    errors: exported.erc.filter(issue => issue.type === 'error' || issue.type === 'fatalError').length,
    warnings: exported.erc.filter(issue => issue.type === 'warn').length,
    unknown: exported.erc.filter(issue => !['error', 'fatalError', 'warn'].includes(issue.type ?? '')).length,
  };
  evidence.erc = erc;
  if (erc.errors || erc.unknown) {
    evidence.status = erc.errors ? 'fail' : 'indeterminate';
    process.exitCode = erc.errors ? 2 : 3;
    return;
  }
  evidence.status = 'schematic-generated';
  saveEvidence();
  close();
  const routingFolder = existsSync(join(run, 'pcb')) ? 'pcb-' + Date.now() : 'pcb';
  evidence.routingFolder = routingFolder;
  const routed = spawnSync(process.execPath, [fileURLToPath(new URL('./route-cli.ts', import.meta.url)),
    join(run, routingFolder), '--source', join(run, 'project'), '--circuit', join(run, 'circuit.json')],
    { stdio: 'inherit', windowsHide: true, timeout: 600000 });
  if (routed.error) throw routed.error;
  evidence.routingExitCode = routed.status;
  const pcbRecord = join(run, routingFolder, 'result.json');
  if (routed.status !== 0 && existsSync(pcbRecord))
    evidence.error = JSON.parse(readFileSync(pcbRecord, 'utf8')).error ?? 'PCB 检查未通过，详见 ' + routingFolder + '/result.json';
  if (routed.status === 0) {
    const pcbBom = readBom(readFileSync(join(run, routingFolder, 'bom.tsv'), 'utf8'));
    const pcbBomCheck = compareBom(schematicBom, pcbBom);
    evidence.pcbBomVerification = pcbBomCheck;
    if (pcbBomCheck.status !== 'pass') {
      evidence.status = 'fail';
      process.exitCode = 2;
      return;
    }
  }
  evidence.status = routed.status === 0 ? erc.warnings ? 'indeterminate' : 'pass' : 'fail';
  process.exitCode = routed.status === 0 ? erc.warnings ? 3 : 0 : routed.status === 2 ? 2 : 1;
  saveEvidence();
  console.log('完整生成结果 '+run);
}

main().catch(error => {
  evidence.status = 'error';
  evidence.error = error instanceof Error ? error.message : String(error);
  console.error(evidence.error);
  process.exitCode = 1;
}).finally(() => {
  try { close(); }
  finally {
    if (initialized) saveEvidence();
  }
});
