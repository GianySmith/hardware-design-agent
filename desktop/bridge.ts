import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { appAction } from './app-service.ts';
import type { AppRequest } from './app-service.ts';

const emit = (item: unknown) => process.stdout.write(JSON.stringify(item) + '\n');
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
let started = false, cancelled = false, cancelFile: string | undefined;
async function start(line: string) {
  try {
    if (line.length > 100000) throw Error('应用请求过长');
    const input = JSON.parse(line);
    const request = input as AppRequest;
    if (!request.workspace || typeof request.workspace !== 'string') throw Error('设计保存位置无效');
    const control = join(resolve(request.workspace), '.control'); mkdirSync(control, { recursive: true });
    cancelFile = join(control, randomUUID() + '.cancel');
    const data = await appAction(request, { cancelled: () => cancelled, cancelFile,
      progress: message => emit({ type: 'progress', message }) });
    emit({ type: 'finished', data });
  } catch (error) {
    emit({ type: 'finished', data: { status: cancelled ? 'cancelled' : 'error', message: error instanceof Error ? error.message : String(error) } });
    process.exitCode = cancelled ? 0 : 1;
  } finally {
    reader.close(); process.stdin.pause();
  }
}
reader.on('line', line => {
  if (started) {
    try {
      if (JSON.parse(line).operation === 'cancel') {
        cancelled = true;
        if (cancelFile) writeFileSync(cancelFile, 'cancel\n');
        emit({ type: 'progress', message: '正在停止，等待当前 EDA 操作结束；工程将保留。' });
      }
    } catch { /* Additional malformed input never starts a second task. */ }
  } else { started = true; void start(line); }
});
