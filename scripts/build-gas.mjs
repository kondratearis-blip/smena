// Склеивает ядро и адаптер в один файл для Apps Script: node scripts/build-gas.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(join(root, 'js/core.js'), 'utf8');
const adapter = readFileSync(join(root, 'apps-script/sheets-adapter.js'), 'utf8');
const version = (core.match(/VERSION = '([\d.]+)'/) || [])[1] || '?';
const out = `// «Смена» ${version} — код для Google Apps Script. Вставьте целиком в редактор (Расширения → Apps Script).\n// Собрано из js/core.js и apps-script/sheets-adapter.js. Не правьте этот файл руками.\n\n${core}\n\n${adapter}`;
writeFileSync(join(root, 'apps-script/Code.gs'), out);
console.log(`apps-script/Code.gs: ${(out.length / 1024).toFixed(1)} КБ, версия ${version}`);
