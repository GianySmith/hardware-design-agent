import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appAction, desktopPlanDigest } from '../app-service.ts';
import { openLceda, runLceda, waitForLcedaProject } from '../../eda-acceptance/lceda.ts';
import { baselineFingerprint } from '../../eda-generation/revision-review.ts';
import { readSchematicWiringCode } from '../../eda-generation/schematic-wiring.ts';

// Exercise the desktop service against an isolated project in the local editor.
const fixture = fileURLToPath(new URL('../../eda-generation/examples/rc-generated/', import.meta.url));
const runs = fileURLToPath(new URL('../runs/', import.meta.url));
mkdirSync(runs, { recursive: true });
const workspace = mkdtempSync(join(runs, 'recovery-'));
console.log(workspace);
const job = join(workspace, 'interrupted');
const draft = join(job, 'engineering');
const frozen = join(job, 'confirmed-plan');
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const sourceDigest = baselineFingerprint(fixture).digest;
const { values: options } = parseArgs({ options: { 'saved-draft': { type: 'string' } } });
cpSync(join(fixture, 'planning'), frozen, { recursive: true });
cpSync(join(fixture, 'circuit.json'), join(frozen, 'circuit.json'));
const digest = desktopPlanDigest(frozen, 'new');
save(join(frozen, 'desktop-plan.json'), { version: 2, kind: 'new', digest, engineDigest: '' });
save(join(job, 'task.json'), { version: 1, kind: 'new', digest });
cpSync(join(fixture, 'project'), join(draft, 'project'), { recursive: true });
// The distribution example ships the routed PCB. Restore the original generator's
// pre-routing PCB and matching index to reproduce a schematic-stage interruption.
const index = readdirSync(join(draft, 'project')).filter(name => name.endsWith('.eprj3'));
assert.equal(index.length, 1);
cpSync(new URL('./rc-before-routing.eprj3', import.meta.url), join(draft, 'project', index[0]));
cpSync(new URL('./rc-before-routing.epcb2', import.meta.url), join(draft, 'project', 'pcb', 'PCB1.epcb2'));
if (options['saved-draft']) {
  const prior = resolve(options['saved-draft']);
  assert.equal(read(join(prior, 'result.json')).scenario, 'controlled interruption fixture');
  cpSync(join(prior, 'project', 'sch'), join(draft, 'project', 'sch'), { recursive: true });
}
cpSync(join(frozen, 'circuit.json'), join(draft, 'circuit.json'));
save(join(draft, 'result.json'), { status: 'cancelled', plan: read(join(draft, 'circuit.json')), scenario: 'controlled interruption fixture' });

type WireData = { wires: { id: string }[]; labels: { id: string; parent: string }[] };
type ProjectInfo = { uuid: string; data?: { schematic?: { name: string; page: { uuid: string; name: string }[] } }[] };
async function inspect(folder: string, interrupt = false) {
  const project = join(folder, 'project');
  const files = readdirSync(project).filter(name => name.endsWith('.eprj3'));
  assert.equal(files.length, 1);
  const file = join(project, files[0]);
  const page = Object.keys(read(file).profile.sheets)[0];
  const opened = openLceda(file);
  console.log('已打开测试副本', opened.sessionId);
  const invoke = (code: string) => runLceda('invoke', '--session', opened.sessionId, '--ext-uuid', 'eda', '--code', code);
  try {
    assert.equal(resolve(opened.path!), resolve(file));
    const findSheet = (project: ProjectInfo) => project.data?.find(board =>
      board.schematic?.page?.some(entry => entry.uuid === page))?.schematic;
    const current = await waitForLcedaProject<ProjectInfo>(opened.sessionId, project => !!findSheet(project), '等待测试副本');
    const sheet = findSheet(current)!;
    const target = { projectId: current.uuid, schematicName: sheet.name, pageName: sheet.page.find(entry => entry.uuid === page)!.name };
    const tab = invoke('return await eda.dmt_EditorControl.openDocument(' + JSON.stringify(page) + ')');
    invoke('return await eda.dmt_EditorControl.waitForDocumentReady(' + JSON.stringify(tab) + ')');
    const snapshot = invoke(readSchematicWiringCode) as WireData;
    console.log('读回图元', snapshot.wires.length, snapshot.labels.length);
    if (interrupt) {
      assert.equal(folder, draft);
      assert.equal(snapshot.wires.length, 8);
      assert.equal(snapshot.labels.length, 8);
      const wire = snapshot.wires[0].id;
      const label = snapshot.labels.find(item => item.parent !== wire)!;
      invoke(`const target=${JSON.stringify(target)};
        const label=await eda.sch_SourcePrimitiveAttribute.removeNetLabel({...target,primitiveId:${JSON.stringify(label.id)}});
        if(!label.ok)throw Error(JSON.stringify(label));
        const wire=await eda.sch_SourcePrimitiveWire.remove({...target,primitiveId:${JSON.stringify(wire)}});
        if(!wire.ok)throw Error(JSON.stringify(wire));
        const saved=await eda.sch_SourceDocument.waitForPersistReady({projectId:target.projectId,timeoutMs:15000});
        if(!saved.ok)throw Error(JSON.stringify(saved));
        return await eda.sch_Document.save();`);
    }
    return snapshot;
  } finally { runLceda('session', 'close', '--session', opened.sessionId, '--destroy'); }
}
if (!options['saved-draft']) await inspect(draft, true);
const partial = await inspect(draft);
save(join(workspace, 'partial-wiring.json'), partial);
assert.equal(partial.wires.length, 7);
assert.equal(partial.labels.length, 6);
const draftDigest = baselineFingerprint(draft).digest;
const context = { progress: console.log, cancelled: () => false, cancelFile: join(workspace, 'cancel') };
const request = { workspace, runFolder: draft };
assert.equal((await appAction({ ...request, operation: 'inspect-run' }, context)).status, 'recoverable');
const result = await appAction({ ...request, operation: 'resume' }, context);
assert.equal(result.status, 'pass', String(result.message));
const folder = String(result.folder);
const evidence = read(join(folder, 'result.json'));
assert.deepEqual(evidence.wiring, { reusedWires: 7, reusedLabels: 6, newWires: 1, newLabels: 2 });
assert.equal(evidence.resumedProjectDigest, draftDigest);
const recovered = await inspect(folder);
save(join(workspace, 'wiring-comparison.json'), { partial, recovered });
assert.equal(recovered.wires.length, 8);
assert.equal(recovered.labels.length, 8);
for (const wire of partial.wires) assert.deepEqual(recovered.wires.find(item => item.id === wire.id), wire);
for (const label of partial.labels) assert.deepEqual(recovered.labels.find(item => item.id === label.id), label);
assert.equal(baselineFingerprint(draft).digest, draftDigest);
assert.equal(baselineFingerprint(fixture).digest, sourceDigest);
const pcb = read(join(folder, evidence.routingFolder, 'result.json'));
assert.deepEqual(evidence.erc, { errors: 0, warnings: 0, unknown: 0 });
assert.equal(pcb.reopenedInspection.drc.totalCount, 0);
assert.equal(pcb.reopenedInspection.ratlines.total, 0);
const report = { design: result.design, wiring: evidence.wiring, sourceDigest, draftDigest, erc: evidence.erc,
  drc: pcb.reopenedInspection.drc.totalCount, ratlines: pcb.reopenedInspection.ratlines.total, copper: pcb.reopenedInspection.copper.length };
save(join(workspace, 'recovery-verification.json'), report);
console.log(report);
