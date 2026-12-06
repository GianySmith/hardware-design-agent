import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { configureModel } from '../eda-acceptance/agent.ts';
import { runLceda } from '../eda-acceptance/lceda.ts';
import { planGeneration } from './generation-planner.ts';
import type { PartInfo } from './generation-planner.ts';
import { deviceQuery } from './device-query.ts';

async function main() {
  const input = process.argv[2];
  const destination = process.argv[3];
  if (!input || !destination || process.argv.length !== 4) throw Error('用法为 plan-cli.ts <需求文本文件> <新输出目录>');
  const requirement = readFileSync(resolve(input), 'utf8').trim();
  const output = resolve(destination);
  mkdirSync(dirname(output), { recursive: true });
  mkdirSync(output);
  const responses: unknown[] = [];
  const transcript: unknown[] = [];
  const { model, complete } = configureModel(process.env, { maxTokens: 4000, onResponse: metadata => responses.push(metadata) });
  const session = runLceda('open', '--headless', 'true') as { sessionId: string };
  const invoke = (code: string) => runLceda('invoke', '--session', session.sessionId, '--ext-uuid', 'eda', '--code', code);
  try {
    const result = await planGeneration(requirement, {
      async lookup(lcsc) {
        console.log('查询真实器件 '+lcsc);
        return invoke(`
          const {libraryUuid:lib,device:part}=${deviceQuery(lcsc)};
          const geometry=await eda.lib_Symbol.getGeometry(part.symbolUuid||part.symbol?.uuid,lib);
          return {lcsc:${JSON.stringify(lcsc)},name:part.name,properties:part.otherProperty,pins:geometry?.pins??[]};
        `) as PartInfo;
      },
      async search(keyword) {
        console.log('搜索候选器件 '+keyword);
        return invoke(`
          const results=await eda.lib_Device.search(${JSON.stringify(keyword)},undefined,undefined,undefined,5,1);
          return results.map(part=>({name:part.name,description:part.description,lcsc:part.otherProperty?.['Supplier Part']}));
        `);
      },
    }, async (messages, tools) => {
      const request = structuredClone(messages);
      try {
        const reply = await complete(messages, tools);
        transcript.push({ request, reply });
        return reply;
      } catch (error) {
        transcript.push({ request, error: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        writeFileSync(resolve(output, 'model-transcript.json'), JSON.stringify(transcript, null, 2) + '\n');
      }
    });
    writeFileSync(resolve(output, 'planning-record.json'), JSON.stringify({
      startedFrom: input, model, responses, ...result,
    }, null, 2) + '\n');
    if (result.plan) writeFileSync(resolve(output, 'circuit.json'), JSON.stringify(result.plan, null, 2) + '\n');
    const lines = ['# 电路生成计划', '', '**待核对设计定义**', '', requirement, '',
      ...result.questions.map(question => '- '+question)];
    if (result.plan) {
      lines.push(`板框为 ${result.plan.board.widthMm} × ${result.plan.board.heightMm} mm，双层。`, '',
        '| 位号 | 真实器件料号 | 型号 | 规格值 | PCB 位置（mm） |', '| --- | --- | --- | --- | --- |',
        ...result.plan.components.map(component => {
          const actual = result.parts.find(part => part.lcsc === component.lcsc);
          return `| ${component.ref} | ${component.lcsc} | ${actual?.name} | ${actual?.properties.Value ?? '—'} | ${component.pcb.xMm}、${component.pcb.yMm}，旋转 ${component.pcb.rotation}° |`;
        }),
        '', '| 网络 | 引脚连接 |', '| --- | --- |',
        ...result.plan.nets.map(net => `| ${net.name} | ${net.pins.join('、')} |`));
    }
    writeFileSync(resolve(output, 'review.md'), lines.join('\n') + '\n');
    console.log('计划状态 '+result.status+'，保存于 '+output);
    process.exitCode = 3;
  } finally {
    writeFileSync(resolve(output, 'model-responses.json'), JSON.stringify(responses, null, 2) + '\n');
    runLceda('session', 'close', '--session', session.sessionId, '--destroy');
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
