import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Complete } from '../../eda-acceptance/agent.ts';
import type { CircuitPlan } from '../../eda-generation/circuit.ts';
import type { LibraryTools, PartInfo } from '../../eda-generation/generation-planner.ts';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  providers: { type: 'string', default: 'deepseek,qwen,zhipu' },
  install: { type: 'string' },
} });
if (positionals.length !== 1) throw Error('用法：benchmark-models.ts <新报告目录> [--providers deepseek,qwen,zhipu] [--install <安装目录>]');
const root = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(positionals[0]);
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const commit = git('rev-parse', 'HEAD');
const dirty = !!git('status', '--porcelain');
const text = (path: string) => readFileSync(join(root, path), 'utf8');
const json = (path: string) => JSON.parse(text(path));
const fixture = (name: string) => 'eda-generation/examples/' + name;
const providers = {
  deepseek: { key: 'DEEPSEEK_API_KEY', modelVar: 'DEEPSEEK_MODEL', baseVar: 'DEEPSEEK_BASE_URL',
    model: 'deepseek-flash', base: 'https://api.deepseek.com' },
  qwen: { key: 'DASHSCOPE_API_KEY', modelVar: 'DASHSCOPE_MODEL', baseVar: 'DASHSCOPE_BASE_URL',
    model: 'qwen3.5-plus', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  zhipu: { key: 'ZHIPUAI_API_KEY', modelVar: 'ZHIPUAI_MODEL', baseVar: 'ZHIPUAI_BASE_URL',
    model: 'glm-4.5-air', base: 'https://open.bigmodel.cn/api/paas/v4' },
};
type Provider = keyof typeof providers;
const selection = [...new Set(values.providers.split(',').map(name => name.trim()))];
assert.ok(selection.every(name => Object.hasOwn(providers, name)), '提供商使用 deepseek、qwen、zhipu');

const install = values.install ? resolve(values.install) : undefined;
const engine = install ? join(install, 'app') : root;
let appVersion: string | undefined;
let manifestSha256: string | undefined;
if (install) {
  const manifestFile = readFileSync(join(install, 'build-info.json'), 'utf8');
  const manifest = JSON.parse(manifestFile);
  assert.equal(manifest.schemaVersion, 2, '安装包清单版本不支持');
  assert.equal(manifest.sourceBaseCommit, commit, '安装包与用例所在的源码提交不同');
  assert.ok(!manifest.sourceDirty && !dirty, '同版本评测需要来自干净提交的安装包和用例');
  assert.equal(resolve(process.execPath).toLowerCase(), join(install, 'runtime/node.exe').toLowerCase(), '请使用安装目录自带的 Node');
  const verifiedFiles = new Set<string>();
  for (const file of manifest.files) {
    const path = resolve(install, file.path);
    const rel = relative(install, path);
    assert.ok(rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep), '安装包清单含无效路径');
    assert.equal(sha256(readFileSync(path)), file.sha256, '安装包文件变化：' + file.path);
    verifiedFiles.add(file.path);
  }
  for (const path of ['runtime/node.exe', 'app/eda-acceptance/agent.ts', 'app/eda-generation/generation-planner.ts',
    'app/eda-generation/revision-planner.ts']) assert.ok(verifiedFiles.has(path), '安装包清单缺少 ' + path);
  appVersion = manifest.version;
  manifestSha256 = sha256(manifestFile);
}
const fromEngine = (path: string) => import(pathToFileURL(join(engine, path)).href);
const { configureModel } = await fromEngine('eda-acceptance/agent.ts') as typeof import('../../eda-acceptance/agent.ts');
const { parseDesignExports } = await fromEngine('eda-acceptance/exports.ts') as typeof import('../../eda-acceptance/exports.ts');
const { parseCircuit, verifySchematic } = await fromEngine('eda-generation/circuit.ts') as typeof import('../../eda-generation/circuit.ts');
const { planGeneration } = await fromEngine('eda-generation/generation-planner.ts') as typeof import('../../eda-generation/generation-planner.ts');
const { planRevision } = await fromEngine('eda-generation/revision-planner.ts') as typeof import('../../eda-generation/revision-planner.ts');

const circuit = parseCircuit(json(fixture('rc-generated/circuit.json')));
const baselineExports = json(fixture('rc-revision-agent/planning/baseline-exports.json'));
const baseline = parseDesignExports(baselineExports);
assert.equal(verifySchematic(circuit, baselineExports.netlist).status, 'pass');
const partEvidence = [
  fixture('rc-generated/planning/planning-record.json'),
  fixture('rc-revision-agent/planning/planning-record.json'),
  'desktop/examples/testpoint-ui/planning-record.json',
];
const parts = new Map<string, PartInfo>(partEvidence.flatMap(path =>
  (json(path).parts as PartInfo[]).map(part => [part.lcsc, part] as const)));
assert.deepEqual([...parts.keys()].sort(), ['C168753', 'C176465', 'C238128', 'C49661', 'C58594']);
const library: LibraryTools = {
  async lookup(lcsc) {
    const part = parts.get(lcsc);
    if (!part) throw Error('固定评测器件集没有料号 ' + lcsc);
    return structuredClone(part);
  },
  async search(keyword) {
    const search = keyword.trim().toLowerCase();
    return [...parts.values()].filter(part => [part.name, part.lcsc, part.properties['Manufacturer Part'], part.properties.Value]
      .some(value => value?.toLowerCase().includes(search)))
      .map(part => ({ name: part.name, lcsc: part.lcsc, description: part.properties.Value }));
  },
};
const testpoint = json(fixture('rc-add-test-point.json'));
const replacement = json(fixture('rc-revision.json'));
const cases = [
  { id: 'rc-new', group: '新建 RC', input: text(fixture('rc-filter.txt')).trim(), expected: 'plan', kind: 'generation' },
  { id: 'missing', group: '缺参澄清', input: text(fixture('incomplete-filter.txt')).trim(), expected: 'questions', kind: 'generation' },
  { id: 'replace', group: '同封装换料', input: replacement.requirement, expected: 'replacement', kind: 'revision' },
  { id: 'testpoint', group: '增量补线边界', input: testpoint.requirement, expected: 'addition', kind: 'revision' },
  { id: 'unsupported', group: '增量补线边界', input: text(fixture('unsupported-revision.txt')).trim(), expected: 'questions', kind: 'revision' },
] as const;
const suiteHash = sha256(JSON.stringify({ cases, circuit, baselineExports, parts: [...parts], replacement, testpoint }));
mkdirSync(dirname(output), { recursive: true });
mkdirSync(output);
type ResponseMetadata = { id?: string; model?: string; created?: number; usage?: unknown; systemFingerprint?: string };
type Result = { provider: Provider; model: string; status: 'unconfigured'; requiredEnvironment: string } |
  { provider: Provider; model: string; case: string; status: 'pass' | 'fail'; firstPass: boolean; milliseconds: number;
    responses: ResponseMetadata[]; detail: unknown };
const command = (install ? '<安装目录>/runtime/node.exe' : 'node') +
  ' desktop/verification/benchmark-models.ts <新报告目录> --providers ' + selection.join(',') + (install ? ' --install <安装目录>' : '');
const report = { commit, dirty, appVersion, manifestSha256, node: process.version, suiteHash, cases, command,
  execution: install ? 'installed-engine' : 'source-engine', toolData: 'archived-real-lceda-exports',
  results: [] as Result[], summary: [] as Record<string, unknown>[], status: 'running', releaseEligible: false };
const save = () => writeFileSync(join(output, 'benchmark.json'), JSON.stringify(report, null, 2) + '\n');
save();

const graph = (plan: CircuitPlan) => plan.nets.map(net => [...net.pins].sort().join(',')).sort();
let failures = 0, unconfigured = 0;
for (const name of selection as Provider[]) {
  const provider = providers[name];
  const key = process.env[provider.key]?.trim();
  const model = process.env[provider.modelVar]?.trim() || provider.model;
  const baseUrl = process.env[provider.baseVar]?.trim() || provider.base;
  if (!key) {
    unconfigured++;
    report.results.push({ provider: name, model, status: 'unconfigured', requiredEnvironment: provider.key });
    save();
    continue;
  }
  for (const item of cases) {
    const started = performance.now();
    const responses: ResponseMetadata[] = [];
    let candidates = 0;
    let verified = false;
    let detail: unknown;
    try {
      const { complete } = configureModel({ EDA_AGENT_BASE_URL: baseUrl, EDA_AGENT_MODEL: model, EDA_AGENT_API_KEY: key,
        EDA_AGENT_TIMEOUT_MS: process.env.EDA_AGENT_TIMEOUT_MS }, { maxTokens: 3000, onResponse: meta => responses.push(meta) });
      const measured: Complete = async (messages, tools) => {
        const reply = await complete(messages, tools);
        if (!reply.tool_calls?.length) candidates++;
        return reply;
      };
      if (item.kind === 'generation') {
        const actual = await planGeneration(item.input, library, measured);
        if (item.expected === 'questions') {
          assert.equal(actual.status, 'indeterminate');
          assert.equal(actual.plan, null);
          assert.ok(actual.questions.length);
          detail = { questions: actual.questions };
        } else {
          assert.equal(actual.status, 'pending_review');
          assert.ok(actual.plan);
          assert.deepEqual(actual.plan.board, circuit.board);
          assert.deepEqual(actual.plan.components.map(part => part.ref + ':' + part.lcsc).sort(),
            circuit.components.map(part => part.ref + ':' + part.lcsc).sort());
          assert.deepEqual(graph(actual.plan), graph(circuit));
          assert.equal(actual.plan.noConnect?.length ?? 0, 0);
          detail = { plan: actual.plan };
        }
      } else {
        const actual = await planRevision(item.input, circuit, baseline, library, measured);
        if (item.expected === 'questions') {
          assert.equal(actual.status, 'indeterminate');
          assert.equal(actual.proposal, null);
          assert.ok(actual.questions.length);
          detail = { questions: actual.questions };
        } else {
          assert.equal(actual.status, 'pending_review');
          assert.deepEqual(actual.proposal?.request, item.expected === 'replacement' ? replacement : testpoint);
          detail = { proposal: actual.proposal };
        }
      }
      verified = true;
    } catch (error) {
      failures++;
      detail = { error: error instanceof Error ? error.message : String(error) };
    }
    const result: Result = { provider: name, model, case: item.id, status: verified ? 'pass' : 'fail', firstPass: verified && candidates === 1,
      milliseconds: Math.round(performance.now() - started), responses, detail };
    report.results.push(result);
    save();
    console.log(name, item.id, result.status, result.milliseconds + ' ms');
  }
}
for (const provider of selection) {
  const completed = report.results.filter(result => result.provider === provider && result.status !== 'unconfigured')
    .filter(result => 'responses' in result);
  if (!completed.length) continue;
  const responses = completed.flatMap(result => result.responses);
  const counts = (field: string) => {
    const sizes = responses.map(response => (response.usage as Record<string, unknown> | undefined)?.[field]);
    return sizes.length && sizes.every(size => typeof size === 'number') ? (sizes as number[]).reduce((sum, size) => sum + size, 0) : null;
  };
  report.summary.push({ provider, model: completed[0].model, casesPassed: completed.filter(result => result.status === 'pass').length,
    casesRun: completed.length, firstPassRate: completed.filter(result => result.firstPass).length / completed.length,
    milliseconds: completed.reduce((sum, result) => sum + result.milliseconds, 0),
    returnedModels: [...new Set(responses.flatMap(response => response.model ? [response.model] : []))],
    systemFingerprints: [...new Set(responses.flatMap(response => response.systemFingerprint ? [response.systemFingerprint] : []))],
    promptTokens: counts('prompt_tokens'), completionTokens: counts('completion_tokens'), totalTokens: counts('total_tokens') });
}
report.status = failures ? 'fail' : unconfigured ? 'incomplete' : 'pass';
report.releaseEligible = !!install && selection.length === Object.keys(providers).length && report.status === 'pass';
save();
process.exitCode = failures ? 2 : unconfigured ? 3 : 0;
