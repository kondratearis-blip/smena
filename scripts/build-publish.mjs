// Собирает папку для выкладки только из нужных файлов.
// node scripts/build-publish.mjs <папка-назначения> [https://адрес-сайта]
// Адрес нужен, чтобы og:image и canonical стали полными ссылками.
// Сервер облака (server/), спецификации (specs/), скрипты и служебные папки наружу не попадают никогда:
// копируем только список ниже, а в конце проверяем, что ничего лишнего не просочилось.
// Защита от опечатки в пути: скрипт удаляет только свою прежнюю сборку — папку с меткой .smena-publish.
// Корень диска, домашнюю папку, рабочий стол, TEMP, папку проекта и любую папку, внутри которой они лежат, не трогает никогда.
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative, sep, parse } from 'node:path';
import { homedir, tmpdir } from 'node:os';

const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'));
const out = resolve(process.argv[2] || '');
const site = (process.argv[3] || '').replace(/\/+$/, '');
const MARKER = '.smena-publish';
function stop(text) { console.error(text); process.exit(1); }
if (!process.argv[2]) stop('Укажите папку назначения');

// Сравниваем пути без учёта регистра и разделителей (Windows), по настоящему пути, если папка уже есть
const real = (p) => { try { return realpathSync.native(p); } catch (e) { return p; } };
const norm = (p) => resolve(real(p)).replace(/[\\/]+$/, '').toLowerCase();
const same = (a, b) => norm(a) === norm(b);
const inside = (child, parent) => { const c = norm(child), p = norm(parent); return c !== p && c.startsWith(p.endsWith(sep) ? p : p + sep); };
const home = homedir();
const guarded = [root, home, tmpdir(), join(home, 'Desktop'), join(home, 'OneDrive', 'Desktop'), join(home, 'Documents'), join(home, 'Downloads')];
if (process.env.USERPROFILE) guarded.push(process.env.USERPROFILE, join(process.env.USERPROFILE, 'Desktop'));
if (process.env.TEMP) guarded.push(process.env.TEMP);
if (same(out, parse(out).root)) stop('Корень диска для выкладки не годится — укажите отдельную папку, например ' + join(tmpdir(), 'smena-publish'));
for (const g of guarded) {
  if (same(out, g) || inside(g, out)) stop('Эту папку скрипт не тронет: ' + out + '. Укажите отдельную папку для выкладки, например ' + join(tmpdir(), 'smena-publish'));
}
if (inside(out, root)) stop('Папку выкладки держите вне проекта');

// SMENA_PUBLISH_CHECK_ONLY=1 — только проверить путь и выйти, ничего не создавая и не удаляя
// (так тесты проверяют отказы на опасных путях: сломайся защита — всё равно ничего не пропадёт)
const CHECK_ONLY = process.env.SMENA_PUBLISH_CHECK_ONLY === '1';

// Существующая папка: удаляем, только если это наша прежняя сборка (есть метка). Пустую используем как есть.
// Непустую без метки не трогаем: в ней может быть что угодно.
if (existsSync(out)) {
  if (!statSync(out).isDirectory()) stop('По этому пути лежит файл, а не папка: ' + out);
  const ours = existsSync(join(out, MARKER));
  if (!ours && readdirSync(out).length) stop('Папка ' + out + ' не пустая и собрана не этим скриптом (нет метки ' + MARKER + '). Ничего не удалено — укажите новую или пустую папку.');
  if (ours && !CHECK_ONLY) rmSync(out, { recursive: true, force: true });
}
if (CHECK_ONLY) { console.log('Путь подходит для выкладки: ' + out); process.exit(0); }

const FILES = ['index.html', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'og.png', 'apps-script/Code.gs'];
const DIRS = ['css', 'js'];
// Чего не должно быть в выкладке ни на каком уровне: сервер облака, спецификации, скрипты, служебные папки,
// локальное состояние wrangler, зависимости и секреты
const NEVER = new Set(['server', 'specs', 'scripts', '.specify', '.claude', '.wrangler', 'node_modules', '.git', '.env', '.dev.vars']);
const skip = (src) => relative(root, src).split(sep).some((part) => NEVER.has(part) || part.startsWith('.env'));

mkdirSync(join(out, 'apps-script'), { recursive: true });
// Метка «эту папку собрал build-publish.mjs»: по ней следующая сборка вправе её заменить
writeFileSync(join(out, MARKER), 'Папку собрал scripts/build-publish.mjs проекта «Смена». Следующая сборка в эту же папку заменит её целиком.\n');
FILES.forEach((f) => cpSync(join(root, f), join(out, f)));
DIRS.forEach((d) => cpSync(join(root, d), join(out, d), { recursive: true, filter: (src) => !skip(src) }));

let html = readFileSync(join(out, 'index.html'), 'utf8');
if (site) {
  html = html.replace('<meta property="og:image" content="og.png">', `<meta property="og:image" content="${site}/og.png">\n  <meta property="og:url" content="${site}/">\n  <link rel="canonical" href="${site}/">`);
}
writeFileSync(join(out, 'index.html'), html);

writeFileSync(join(out, '_headers'), [
  '/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=(self)',
  '/apps-script/Code.gs',
  '  Content-Type: text/plain; charset=utf-8',
  '/manifest.webmanifest',
  '  Content-Type: application/manifest+json; charset=utf-8',
  ''
].join('\n'));

// Последняя проверка: в готовой папке нет ничего из запретного списка
const leaks = [];
const walk = (dir) => readdirSync(dir).forEach((f) => {
  const p = join(dir, f);
  if (NEVER.has(f) || f.startsWith('.env')) leaks.push(relative(out, p));
  else if (statSync(p).isDirectory()) walk(p);
});
walk(out);
if (leaks.length) {
  // Удаляем только свою сборку (с меткой), иначе лишь сообщаем
  const ours = existsSync(join(out, MARKER));
  if (ours) rmSync(out, { recursive: true, force: true });
  console.error('В выкладку попало лишнее' + (ours ? ', папка удалена: ' : ': ') + leaks.join(', '));
  process.exit(1);
}

const count = (dir) => readdirSync(dir).reduce((n, f) => n + (statSync(join(dir, f)).isDirectory() ? count(join(dir, f)) : 1), 0);
console.log(`Готово: ${out} — файлов ${count(out)}${site ? ', адрес ' + site : ''}`);
