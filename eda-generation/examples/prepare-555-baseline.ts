import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promoteDesign } from '../../desktop/app-service.ts';

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length) throw Error('用法：prepare-555-baseline.ts <新基准目录>');
const fixture = fileURLToPath(new URL('./555-breathing-layout-verified/', import.meta.url));
console.log(promoteDesign(fixture, 'new', resolve(output)));
