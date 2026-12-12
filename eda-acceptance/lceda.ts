import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDesignExports } from './exports.ts';

const projectFolders = ['sch', 'pcb', 'panel'];

class PageLookupTimeout extends Error {}
export class LcedaExecutableNotFound extends Error {}

export function runLceda(command: string, ...args: string[]): unknown {
  if (process.env.EDA_AGENT_CANCEL_FILE && existsSync(process.env.EDA_AGENT_CANCEL_FILE) &&
      !(command === 'session' && args[0] === 'close')) throw new Error('任务已停止，当前工程和进度已保留');
  return executeLceda(command, args);
}

export function openLceda(path?: string, visible = false) {
  const args = path ? ['--path', path] : [];
  const headless = !(visible || process.env.LCEDA_SHOW_WINDOWS === '1');
  return runLceda('open', ...args, '--headless', String(headless)) as { sessionId: string; path?: string };
}

export async function waitForLcedaProject<T>(sessionId: string, matches: (project: T) => boolean, step: string) {
  const deadline = Date.now() + 60000;
  let lastTimeout: Error | undefined;
  do {
    // Probe once per request. The renderer can complete loading between probes.
    try {
      const project = runLceda('invoke', '--session', sessionId, '--ext-uuid', 'eda', '--timeout', '8000',
        '--code', 'return await eda.dmt_Project.getCurrentProjectInfo();') as T | undefined;
      if (project && matches(project)) return project;
    } catch (error) {
      if (!(error instanceof PageLookupTimeout)) throw error;
      lastTimeout = error;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  } while (Date.now() < deadline);
  throw Error(step + '超时', { cause: lastTimeout });
}

// Used only to cancel the caller's known job during cleanup after a stop request.
export function cleanupLceda(command: string, ...args: string[]): unknown {
  return executeLceda(command, args);
}

function executeLceda(command: string, args: string[]): unknown {
  const executable = process.env.LCEDA_CLI?.trim() || 'lceda-pro.exe';
  const proc = spawnSync(executable, [command, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 75000, maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error) {
    const code = 'code' in proc.error ? proc.error.code : undefined;
    if (code === 'ENOENT') throw new LcedaExecutableNotFound('找不到 lceda-pro.exe。请把它加入 PATH，或用 LCEDA_CLI 指定完整路径。');
    throw new Error(`嘉立创 CLI ${command} 无法执行（${code ?? proc.error.message}）`);
  }
  let reply;
  try {
    reply = JSON.parse(proc.stdout.trim());
  } catch {
    throw new Error(`嘉立创 CLI ${command} 未返回可解析的 JSON（退出码 ${proc.status ?? '未知'}）`);
  }
  if (reply?.ok !== true || proc.status !== 0) {
    if (command === 'invoke' && reply?.error?.code === 'REQUEST_TIMEOUT') {
      throw new PageLookupTimeout(`嘉立创 CLI 未在时限内返回数据：${reply.error.message}`);
    }
    throw new Error(`嘉立创 CLI ${command} 失败：${reply?.error?.message ?? `退出码 ${proc.status ?? '未知'}`}`);
  }
  return reply.value;
}

function copyProject(source: string, stage: string) {
  const file = basename(source);
  const directory = dirname(source);
  copyFileSync(source, join(stage, file));
  for (const entry of projectFolders) {
    const original = join(directory, entry);
    if (!existsSync(original)) continue;
    cpSync(original, join(stage, entry), {
      recursive: true,
      filter: path => {
        if (lstatSync(path).isSymbolicLink()) throw new Error(`工程目录包含链接，请先导出完整的本地工程：${basename(path)}`);
        return true;
      },
    });
  }
  return join(stage, file);
}

export function readLcedaProject(project: URL) {
  return parseDesignExports(exportLcedaProject(project));
}

export function exportLcedaProject(project: URL) {
  const requested = fileURLToPath(project);
  if (extname(requested).toLowerCase() !== '.eprj3' || !existsSync(requested) || !statSync(requested).isFile()) {
    throw new Error(`请提供实际存在的 .eprj3 工程索引文件：${requested}`);
  }
  const source = realpathSync(requested);
  try {
    return readProjectCopy(source);
  } catch (error) {
    if (!(error instanceof Error && error.cause instanceof PageLookupTimeout)) throw error;
    return readProjectCopy(source);
  }
}

function readProjectCopy(source: string) {
  const scratchRoot = realpathSync(tmpdir());
  const stage = realpathSync(mkdtempSync(join(scratchRoot, 'eda-acceptance-')));
  if (dirname(stage) !== scratchRoot) throw new Error('无法确认临时目录的位置');
  try {
    const stagedProject = copyProject(source, stage);
    const opened = openLceda(stagedProject.replaceAll('\\', '/'));
    const session = opened?.sessionId;
    if (typeof session !== 'string' || !session) throw new Error('嘉立创 CLI 未返回会话 ID');
    const invoke = (step: string, code: string, initializing = false) => {
      try {
        return runLceda('invoke', '--session', session, '--ext-uuid', 'eda', '--code', code,
          ...(initializing ? ['--timeout', '25000'] : []));
      } catch (error) {
        throw new Error(`${step}（${basename(source)}）：${error instanceof Error ? error.message : String(error)}`,
          initializing && error instanceof PageLookupTimeout ? { cause: error } : undefined);
      }
    };
    try {
      if (typeof opened?.path !== 'string' || resolve(opened.path) !== stagedProject) {
        throw new Error('嘉立创 CLI 返回的路径与待验收的临时工程不一致');
      }
      const page = invoke('查找原理图页', `
        const deadline = Date.now() + 18000;
        let pages;
        do {
          pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
          if (pages?.length) break;
          await new Promise(resolve => setTimeout(resolve, 500));
        } while (Date.now() < deadline);
        if (pages?.length !== 1) throw Error('验收要求单张原理图页，当前读取到 ' + (pages?.length ?? 0) + ' 页');
        return { id: pages[0].uuid, name: pages[0].name };
      `, true) as { id?: string; name?: string } | undefined;
      if (typeof page?.id !== 'string' || !page.id) throw new Error('嘉立创 CLI 未返回原理图页 ID');
      // Page activation and reads use separate calls so the renderer can finish loading.
      const tab = invoke('打开原理图页', `return await eda.dmt_EditorControl.openDocument(${JSON.stringify(page.id)});`);
      if (typeof tab !== 'string' || !tab) throw new Error('无法打开当前工程的原理图页');
      const parts = invoke('读取原理图器件', `
        const deadline = Date.now() + 15000;
        let parts;
        do {
          parts = (await eda.sch_PrimitiveComponent.getAll())?.filter(part => part.getState_Designator());
          if (parts?.length) break;
          await new Promise(resolve => setTimeout(resolve, 500));
        } while (Date.now() < deadline);
        if (!parts?.length) throw Error('指定原理图页没有读到已分配位号的器件');
        return parts.map(part => {
          const value = part.getState_OtherProperty()?.Value;
          return {
            designator: part.getState_Designator(), primitiveId: part.getState_PrimitiveId(),
            uniqueId: part.getState_UniqueId() || null, schematicValue: typeof value === 'string' ? value : null,
          };
        });
      `);
      const data = invoke('导出原理图 BOM 和网表', `
        const bom = await eda.sch_ManufactureData.getBomFile('BOM', 'csv');
        const netlist = await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2');
        if (!bom || !netlist) throw Error('BOM 或网表导出失败');
        return { bom: await bom.text(), netlist: await netlist.text() };
      `) as { bom?: string; netlist?: string } | undefined;
      if (typeof data?.bom !== 'string' || typeof data.netlist !== 'string') throw new Error('嘉立创 CLI 导出数据不完整');
      return { snapshot: { page, parts }, bom: data.bom, netlist: data.netlist };
    } finally {
      runLceda('session', 'close', '--session', session, '--destroy');
    }
  } finally {
    if (realpathSync(stage) !== stage) throw new Error('临时副本的位置发生变化，无法安全清理');
    rmSync(stage, { recursive: true, maxRetries: 2, retryDelay: 100 });
  }
}
