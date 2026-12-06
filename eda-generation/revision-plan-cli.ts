import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configureModel } from '../eda-acceptance/agent.ts';
import { exportLcedaProject, runLceda } from '../eda-acceptance/lceda.ts';
import { parseDesignExports } from '../eda-acceptance/exports.ts';
import { parseCircuit, verifySchematic } from './circuit.ts';
import { libraryTools } from './library-tools.ts';
import { planRevision } from './revision-planner.ts';
import { baselineFingerprint, makeRevisionReview, renderRevisionReview } from './revision-review.ts';

async function main() {
  const [sourceArg, inputArg, outputArg, ...extra] = process.argv.slice(2);
  if (!sourceArg || !inputArg || !outputArg || extra.length) throw Error('用法：revision-plan-cli.ts <基准案例目录> <需求.txt> <新计划目录>');
  const source = resolve(sourceArg), output = resolve(outputArg);
  const circuit = parseCircuit(JSON.parse(readFileSync(join(source, 'circuit.json'), 'utf8')));
  const requirement = readFileSync(resolve(inputArg), 'utf8').trim();
  const fingerprint = baselineFingerprint(source);
  const indices = readdirSync(join(source, 'project')).filter(name => name.endsWith('.eprj3'));
  if (indices.length !== 1) throw Error('基准目录须包含唯一 project/*.eprj3');
  const responses: unknown[] = [], transcript: unknown[] = [];
  const { model, complete } = configureModel(process.env, { maxTokens: 3000, onResponse: item => responses.push(item) });
  mkdirSync(dirname(output), { recursive: true }); mkdirSync(output);
  const save = (name: string, value: unknown) => writeFileSync(join(output, name), JSON.stringify(value, null, 2) + '\n');
  let session: string | undefined;
  try {
    console.log('读取实际基准工程的副本');
    const exported = exportLcedaProject(pathToFileURL(join(source, 'project', indices[0])));
    const baseline = parseDesignExports(exported);
    if (circuit.questions.length || verifySchematic(circuit, exported.netlist).status !== 'pass' ||
        baseline.parts.length !== circuit.components.length || baseline.materials.size !== circuit.components.length ||
        circuit.components.some(part => baseline.materials.get(part.ref)?.supplierPart !== part.lcsc ||
          baseline.materials.get(part.ref)?.supplier !== 'LCSC')) throw Error('实际基准网表或物料与电路定义不符');
    save('baseline-exports.json', exported); save('baseline-files.json', fingerprint);
    session = (runLceda('open', '--headless', 'true') as { sessionId: string }).sessionId;
    if (!session) throw Error('器件查询会话创建失败');
    const library = libraryTools(code => runLceda('invoke', '--session', session!, '--ext-uuid', 'eda', '--code', code));
    const result = await planRevision(requirement, circuit, baseline, library, async (messages, definitions) => {
      const request = structuredClone(messages);
      try {
        const reply = await complete(messages, definitions); transcript.push({ request, reply }); return reply;
      } catch (error) {
        transcript.push({ request, error: error instanceof Error ? error.message : String(error) }); throw error;
      } finally { save('model-transcript.json', transcript); }
    });
    if (baselineFingerprint(source).digest !== fingerprint.digest) throw Error('规划过程中基准工程发生变化，请重试');
    save('planning-record.json', { source, input: resolve(inputArg), model, responses, ...result });
    if (result.proposal) {
      const review = makeRevisionReview(fingerprint.digest, requirement, result.proposal, circuit);
      save('review.json', review);
      writeFileSync(join(output, 'review.md'), renderRevisionReview(review, circuit,
        new Map([...baseline.materials].map(([ref, material]) => [ref, material.displayedValue]))));
      console.log('计划待核对，确认摘要 ' + review.digest);
    } else writeFileSync(join(output, 'review.md'), '# 改版需要补充信息\n\n' + result.questions.map(question => '- ' + question).join('\n') + '\n');
    console.log('计划状态 ' + result.status + '，保存于 ' + output);
    process.exitCode = 3;
  } catch (error) {
    save('error.json', { status: 'error', error: error instanceof Error ? error.message : String(error) }); throw error;
  } finally {
    save('model-responses.json', responses);
    if (session) runLceda('session', 'close', '--session', session, '--destroy');
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
