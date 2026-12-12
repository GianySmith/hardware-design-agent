import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const productFolder = /^(?:lceda[ -]?pro|easyeda[ -]?pro|jlceda[ -]?pro|嘉立创\s*EDA)/i;
const versionFolder = /^(?:v?\d+\.\d+|lceda[ -]?pro)/i;
const newerFirst = new Intl.Collator('en', { numeric: true }).compare;

function folders(path: string, pattern: RegExp): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && pattern.test(entry.name))
      .map(entry => entry.name).sort((a, b) => newerFirst(b, a));
  } catch {
    return [];
  }
}

export function findLcedaInstallation(roots: string[]): string | undefined {
  for (const root of new Set(roots)) {
    for (const name of folders(root, productFolder)) {
      const product = join(root, name);
      const versions = folders(product, versionFolder).map(version => join(product, version));
      for (const folder of [product, join(product, 'bin'), ...versions]) {
        const executable = join(folder, 'lceda-pro.exe');
        try {
          if (statSync(executable, { throwIfNoEntry: false })?.isFile()) return executable;
        } catch { /* Unreadable installation candidates are skipped. */ }
      }
    }
  }
}

export function windowsLcedaSuggestion(env = process.env): string | undefined {
  if (process.platform !== 'win32' || env.LCEDA_CLI?.trim()) return;
  return findLcedaInstallation([
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.LOCALAPPDATA,
    env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'],
  ].filter((path): path is string => !!path));
}
