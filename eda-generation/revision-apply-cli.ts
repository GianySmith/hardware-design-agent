import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { parseCircuit } from './circuit.ts';
import { baselineFingerprint, makeRevisionReview } from './revision-review.ts';
import type { RevisionReview } from './revision-review.ts';

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { confirm: { type: 'string' } } });
  if (positionals.length !== 3) throw Error('用法：revision-apply-cli.ts <基准案例目录> <已核对计划目录> <新工程目录> --confirm <确认摘要>');
  const [source, folder, run] = positionals.map(path => resolve(path));
  const saved = JSON.parse(readFileSync(join(folder, 'review.json'), 'utf8')) as RevisionReview;
  const circuit = parseCircuit(JSON.parse(readFileSync(join(source, 'circuit.json'), 'utf8')));
  if (saved.version !== 1) throw Error('改版计划版本不支持');
  const current = makeRevisionReview(baselineFingerprint(source).digest, saved.requirement, saved.proposal, circuit);
  if (current.digest !== saved.digest || current.baselineDigest !== saved.baselineDigest) throw Error('基准工程或改版计划已变化，须重新规划和核对');
  if (values.confirm !== current.digest) {
    console.log('请先查看 review.md 并核对计划。执行时用 --confirm 传入该计划的确认摘要。'); process.exitCode = 3; return;
  }
  if (existsSync(run)) throw Error('输出目录已存在，请选择新的工程目录');
  // The executor consumes only the request bound above. It never asks the model for decisions.
  const boundFile = join(folder, 'confirmed-request.json');
  writeFileSync(boundFile, JSON.stringify(current.proposal.request, null, 2) + '\n');
  const confirmedAt = new Date().toISOString();
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./revise-cli.ts', import.meta.url)), source, boundFile, run,
    '--baseline-digest', current.baselineDigest],
    { stdio: 'inherit', windowsHide: true, timeout: 900000 });
  if (result.error) throw result.error;
  if (result.status === null) throw Error('改版进程被中止，查看输出目录中的草稿和记录');
  if (existsSync(join(run, 'result.json'))) writeFileSync(join(run, 'confirmed-plan.json'),
    JSON.stringify({ ...current, confirmedAt }, null, 2) + '\n');
  process.exitCode = result.status;
}
try { main(); } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
