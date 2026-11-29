// Проверка Code.gs на заглушках Google-сервисов: node scripts/test-gas.mjs
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';

let passed = 0, failed = 0;
const ok = (c, name, extra) => { if (c) passed++; else { failed++; console.log('✗', name, extra !== undefined ? JSON.stringify(extra) : ''); } };

// --- Заглушки: таблица из листов-матриц строк ---
function makeSheet(name, id) {
  const data = []; // data[row-1][col-1]
  const fmt = []; // формат ячеек: fmt[row-1][col-1]
  let maxRows = 1000, maxCols = 26;
  const sheet = {
    name, data, fmt,
    getMaxColumns: () => maxCols,
    insertColumnsAfter: (after, n) => { maxCols += n; },
    setMaxColumns: (n) => { maxCols = n; },
    formatAt: (r, c) => (fmt[r - 1] || [])[c - 1],
    getName: () => name,
    getSheetId: () => id,
    getMaxRows: () => maxRows,
    insertRowsAfter: (after, n) => { maxRows += n; },
    getLastRow: () => { for (let r = data.length; r > 0; r--) if (data[r - 1] && data[r - 1].some((v) => v !== '' && v !== undefined)) return r; return 0; },
    deleteRow: (r) => { data.splice(r - 1, 1); fmt.splice(r - 1, 1); },
    setFrozenRows: () => {},
    clear: () => { data.length = 0; fmt.length = 0; },
    autoResizeColumns: () => {},
    getRange: (row, col, nr = 1, nc = 1) => {
      if (row + nr - 1 > maxRows || col + nc - 1 > maxCols) throw new Error('Диапазон за пределами листа');
      const range = {
        setValues: (vals) => { for (let i = 0; i < nr; i++) { data[row - 1 + i] = data[row - 1 + i] || []; for (let j = 0; j < nc; j++) data[row - 1 + i][col - 1 + j] = vals[i][j]; } return range; },
        getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (data[row - 1 + i] || [])[col - 1 + j]; return v === undefined ? '' : String(v); })),
        setNumberFormat: (f) => { for (let i = 0; i < nr; i++) { fmt[row - 1 + i] = fmt[row - 1 + i] || []; for (let j = 0; j < nc; j++) fmt[row - 1 + i][col - 1 + j] = f; } return range; },
        setFontWeight: () => range, setBackground: () => range, setFontColor: () => range
      };
      return range;
    }
  };
  return sheet;
}
const sheets = [];
const ss = {
  getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
  insertSheet: (n) => { const s = makeSheet(n, sheets.length + 1); sheets.push(s); return s; },
  getName: () => 'Смена — Кофейня «Тест»',
  getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST/edit'
};
const props = {};
const logs = [];
const lockLog = []; // порядок: взяли блокировку → flush → сняли
const context = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => { throw new Error('Нет интерфейса'); }, flush: () => { lockLog.push('flush'); } },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
  LockService: { getScriptLock: () => ({ waitLock: () => { lockLog.push('wait'); }, releaseLock: () => { lockLog.push('release'); } }) },
  Utilities: { getUuid: () => randomUUID() },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ text: s, setMimeType() { return this; } }) },
  Logger: { log: (m) => logs.push(m) },
  console
};
vm.createContext(context);
const codeGs = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
vm.runInContext(codeGs, context);

// Code.gs собран из текущих js/core.js и apps-script/sheets-adapter.js (node scripts/build-gas.mjs)
{
  const coreSrc = readFileSync(new URL('../js/core.js', import.meta.url), 'utf8');
  const adapterSrc = readFileSync(new URL('../apps-script/sheets-adapter.js', import.meta.url), 'utf8');
  ok(codeGs.startsWith('// «Смена» ') && codeGs.endsWith(coreSrc + '\n\n' + adapterSrc), 'Code.gs совпадает со сборкой из ядра и адаптера (иначе: node scripts/build-gas.mjs)');
}

const post = (body) => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).text);

// setup
context.setup();
const pass = (logs.join('\n').match(/пароль: ([A-Z0-9-]+)/) || [])[1];
ok(!!pass, 'setup выдал пароль', logs);
ok(/логин: admin/.test(logs.join('\n')), 'setup называет логин admin');
['Сотрудники', 'График', 'Табель', 'Начисления', 'Настройки'].forEach((n) => ok(!!ss.getSheetByName(n), 'лист ' + n));
ok(ss.getSheetByName('Сотрудники').data[0][1] === 'Имя', 'русские заголовки');
const info = JSON.parse(context.doGet().text);
ok(info.ok && info.data.ready && info.data.businessName === 'Кофейня «Тест»', 'doGet: имя из названия таблицы', info);
// Название компании берём только из «Смена — …», иначе — значение по умолчанию
const defName = context.SmenaCore.DEFAULTS.businessName;
ok(context.businessNameFromTitle_('Новая таблица') === defName, 'имя таблицы «Новая таблица» не становится названием');
ok(context.businessNameFromTitle_('Untitled spreadsheet') === defName, 'имя «Untitled spreadsheet» не становится названием');
ok(context.businessNameFromTitle_('Смена - Пекарня') === 'Пекарня', 'префикс «Смена -» с дефисом');
ok(context.businessNameFromTitle_('Смена — ' + 'я'.repeat(80)).length === 60, 'название из таблицы обрезается до 60 символов');
ok(context.businessNameFromTitle_('Смена — ') === defName, 'пустое название после префикса — значение по умолчанию');
// Повторный setup снимает блокировки входа
const lockKeys = ['smena_fails_w', 'smena_fails_a', 'smena_fails_ax'];
lockKeys.forEach((k) => { props[k] = JSON.stringify([Date.now()]); });
context.setup();
ok(/уже настроен/.test(logs[logs.length - 1]), 'повторный setup пароль не меняет');
ok(lockKeys.every((k) => props[k] === '[]'), 'setup снимает блокировки входа', lockKeys.map((k) => props[k]));

// Вход и данные
const admin = post({ action: 'adminLogin', login: 'admin', password: pass });
ok(admin.ok, 'вход админа', admin);
const T = admin.data.token;
const s1 = post({ action: 'saveStaff', token: T, staff: { name: '=HYPERLINK("x")', payType: 'hour', rate: 200 } });
ok(s1.ok && /^\d{6}$/.test(s1.data.pin), 'сотрудник добавлен');
ok(ss.getSheetByName('Сотрудники').data[1][1] === '=HYPERLINK("x")', 'текст с «=» хранится как текст');
const s2 = post({ action: 'saveStaff', token: T, staff: { name: 'Бакыт', payType: 'shift', rate: 1500 } });
const w = post({ action: 'login', pin: s2.data.pin });
ok(w.ok, 'вход работника');
const ci = post({ action: 'clockIn', token: w.data.token });
ok(ci.ok && ci.data.open, 'приход записан в лист', ci);
ok(ss.getSheetByName('Табель').getLastRow() === 2, 'в «Табеле» одна строка');
const co = post({ action: 'clockOut', token: w.data.token });
ok(co.ok && !co.data.open, 'уход записан');
ok(ss.getSheetByName('Табель').data[1][5] !== '', 'время ухода в листе');

// Смены, копия недели, удаление
const mon = '2026-11-09';
for (let i = 0; i < 5; i++) post({ action: 'saveShift', token: T, shift: { staffId: s2.data.staff.id, date: `2026-11-${String(9 + i).padStart(2, '0')}`, start: '09:00', end: '18:00', breakMin: 60 } });
const cw = post({ action: 'copyWeek', token: T, from: mon, to: '2026-11-16', replace: false });
ok(cw.ok && cw.data.shifts.length === 5, 'копия недели в лист', cw);
const cw2 = post({ action: 'copyWeek', token: T, from: mon, to: '2026-11-16', replace: true });
ok(cw2.ok && cw2.data.removed.length === 5 && ss.getSheetByName('График').getLastRow() === 11, 'замена недели: строки удалены и записаны заново', ss.getSheetByName('График').getLastRow());
const rng = post({ action: 'range', token: T, from: '2026-11-16', to: '2026-11-22' });
ok(rng.ok && rng.data.shifts.length === 5, 'чтение диапазона после замены');
lockLog.length = 0;
const del = post({ action: 'deleteShift', token: T, id: rng.data.shifts[0].id });
ok(del.ok && ss.getSheetByName('График').getLastRow() === 10, 'удаление строки смены');
ok(lockLog.join() === 'wait,flush,release', 'записи отправлены в таблицу до снятия блокировки', lockLog);
lockLog.length = 0;
const badShift = post({ action: 'saveShift', token: T, shift: {} });
ok(!badShift.ok && lockLog.join() === 'wait,flush,release', 'при ошибке внутри блокировки flush и снятие тоже выполняются', lockLog);

// Пакет отметок (saveEntries): под блокировкой, строки в «Табеле» по колонкам схемы, при ошибке — ничего
{
  const U = context.SmenaCore.util;
  const today = U.localDate(Date.now(), 360);
  const day = (n) => U.addDays(today, -n);
  const tab = ss.getSheetByName('Табель');
  const rows0 = tab.getLastRow();
  const sid = s2.data.staff.id;
  lockLog.length = 0;
  const se = post({ action: 'saveEntries', token: T, entries: [12, 11, 10].map((n) => ({ staffId: sid, date: day(n), inTime: '09:00', outTime: '18:00' })) });
  ok(se.ok && se.data.entries.length === 3, 'saveEntries: пакет из трёх дней сохранён', se);
  ok(lockLog.join() === 'wait,flush,release', 'saveEntries выполняется под блокировкой, записи отправлены до её снятия', lockLog);
  ok(tab.getLastRow() === rows0 + 3, 'saveEntries: три новые строки в «Табеле»', tab.getLastRow());
  const r1 = tab.data[rows0] || [];
  ok(se.ok && r1[0] === se.data.entries[0].id && r1[1] === sid && r1[3] === day(12) && r1[6] === 'admin' && r1[10] === '1' && (tab.data[rows0 + 2] || [])[3] === day(10), 'saveEntries: колонки — id, сотрудник, дата, «admin», «исправлено»', r1);
  ok(tab.formatAt(rows0 + 1, 5) === '@', 'saveEntries: время в листе — текстом');
  const back = post({ action: 'range', token: T, from: day(12), to: day(10) });
  ok(back.ok && back.data.entries.filter((e) => e.staffId === sid && e.source === 'admin').length === 3, 'saveEntries: отметки читаются обратно из листа');

  // Ошибка в третьем элементе (пересечение с только что сохранённой) — лист не меняется, блокировка снята
  const before = JSON.stringify(tab.data);
  lockLog.length = 0;
  const bad = post({ action: 'saveEntries', token: T, entries: [
    { staffId: sid, date: day(9), inTime: '09:00', outTime: '18:00' },
    { staffId: sid, date: day(8), inTime: '09:00', outTime: '18:00' },
    { staffId: sid, date: day(12), inTime: '17:00', outTime: '20:00' }
  ] });
  ok(!bad.ok && bad.error === U.dayLabel(day(12)) + ': время пересекается с другой отметкой', 'saveEntries: ошибка называет день', bad);
  ok(JSON.stringify(tab.data) === before && tab.getLastRow() === rows0 + 3, 'saveEntries: при ошибке в пакете в лист ничего не попало');
  ok(lockLog.join() === 'wait,flush,release', 'saveEntries: при ошибке блокировка тоже снята', lockLog);
  ok(post({ action: 'saveEntries', token: w.data.token, entries: [{ staffId: sid, date: day(7), inTime: '09:00', outTime: '18:00' }] }).code === 'auth', 'saveEntries: сотруднику нельзя');
  ok(JSON.stringify(tab.data) === before, 'saveEntries: после отказа лист прежний');
}

// Приход и уход за сотрудника с «Главной» (adminClockIn, closeEntry): под блокировкой, уход — в ту же строку «Табеля»
{
  const U = context.SmenaCore.util;
  const tab = ss.getSheetByName('Табель');
  const sid = s1.data.staff.id; // у этого сотрудника отметок ещё нет
  const nowMs = Date.now();
  // Приход 3 ч назад, уход час назад — по поясу компании (+6); около полуночи приход окажется вчерашним вечером
  const inTime = U.localTime(nowMs - 3 * 3600000, 360), outTime = U.localTime(nowMs - 3600000, 360);
  const rows0 = tab.getLastRow();
  lockLog.length = 0;
  const ac = post({ action: 'adminClockIn', token: T, staffId: sid, time: inTime, note: 'забыл отметиться' });
  ok(ac.ok && ac.data.entry.source === 'admin' && ac.data.entry.outAt === '' && ac.data.entry.edited === '1', 'adminClockIn: приход за сотрудника записан', ac);
  ok(lockLog.join() === 'wait,flush,release', 'adminClockIn выполняется под блокировкой, запись отправлена до её снятия', lockLog);
  ok(tab.getLastRow() === rows0 + 1, 'adminClockIn: одна новая строка в «Табеле»', tab.getLastRow());
  const r1 = tab.data[rows0] || [];
  ok(ac.ok && r1[0] === ac.data.entry.id && r1[1] === sid && r1[3] === ac.data.entry.date && r1[4] === ac.data.entry.inAt && r1[5] === '' && r1[6] === 'admin' && r1[9] === 'забыл отметиться' && r1[10] === '1', 'adminClockIn: колонки — id, сотрудник, дата, приход, пустой уход, «admin», заметка, «исправлено»', r1);
  ok(Math.abs(Date.parse(ac.data.entry.inAt) - (nowMs - 3 * 3600000)) < 120000, 'adminClockIn: время прихода — 3 ч назад по поясу компании', ac.data && ac.data.entry.inAt);
  lockLog.length = 0;
  const again = post({ action: 'adminClockIn', token: T, staffId: sid, time: inTime });
  ok(!again.ok && /^Смена уже идёт — с \d\d:\d\d$/.test(again.error) && lockLog.join() === 'wait,flush,release', 'adminClockIn: второй приход — ошибка, блокировка снята', again);
  ok(tab.getLastRow() === rows0 + 1, 'adminClockIn: после ошибки строк столько же');

  lockLog.length = 0;
  const ce = post({ action: 'closeEntry', token: T, id: ac.data.entry.id, time: outTime });
  ok(ce.ok && ce.data.entry.outAt !== '' && ce.data.entry.inAt === ac.data.entry.inAt && ce.data.entry.date === ac.data.entry.date, 'closeEntry: смена закрыта, приход и дата прежние', ce);
  ok(ce.ok && Date.parse(ce.data.entry.outAt) - Date.parse(ce.data.entry.inAt) === 2 * 3600000, 'closeEntry: смена 2 ч (уход через полночь тоже считается верно)', ce.data && ce.data.entry);
  ok(lockLog.join() === 'wait,flush,release', 'closeEntry выполняется под блокировкой, запись отправлена до её снятия', lockLog);
  const r2 = tab.data[rows0] || [];
  ok(tab.getLastRow() === rows0 + 1 && r2[0] === ac.data.entry.id && r2[5] === ce.data.entry.outAt && r2[4] === ac.data.entry.inAt && r2[9] === 'забыл отметиться' && r2[10] === '1', 'closeEntry: уход записан в ту же строку, заметка прежняя', r2);
  ok(tab.formatAt(rows0 + 1, 6) === '@', 'closeEntry: время ухода в листе — текстом');
  const back = post({ action: 'range', token: T, from: ce.data.entry.date, to: ce.data.entry.date });
  ok(back.ok && back.data.entries.some((e) => e.id === ce.data.entry.id && e.outAt === ce.data.entry.outAt && e.inAt === ce.data.entry.inAt), 'closeEntry: отметка читается обратно из листа закрытой');

  const before = JSON.stringify(tab.data);
  lockLog.length = 0;
  const twice = post({ action: 'closeEntry', token: T, id: ac.data.entry.id, time: outTime });
  ok(!twice.ok && twice.error === 'Смена уже закрыта' && lockLog.join() === 'wait,flush,release', 'closeEntry: повторное закрытие — ошибка, блокировка снята', twice);
  ok(post({ action: 'adminClockIn', token: w.data.token, staffId: sid, time: inTime }).code === 'auth', 'adminClockIn: сотруднику нельзя');
  ok(post({ action: 'closeEntry', token: w.data.token, id: ac.data.entry.id, time: outTime }).code === 'auth', 'closeEntry: сотруднику нельзя');
  ok(JSON.stringify(tab.data) === before, 'после ошибок и отказов лист прежний');
}

// Ведомость листом
const ex = post({ action: 'exportSheet', token: T, from: '2026-11-01', to: '2026-11-30' });
ok(ex.ok && ss.getSheetByName(ex.data.sheetName), 'ведомость листом', ex);
const ex2 = post({ action: 'exportSheet', token: T, from: '2026-11-01', to: '2026-11-30' });
ok(ex2.ok && sheets.filter((s) => s.name.startsWith('Ведомость')).length === 1, 'повторная выгрузка перезаписывает лист');
const exSheet = ss.getSheetByName(ex2.data.sheetName);
ok(exSheet.formatAt(2, 1) === '@' && exSheet.formatAt(2, 2) === '@' && exSheet.formatAt(2, 3) === '@', 'имя, должность и оплата в ведомости — текстом');
const hlRow = exSheet.data.findIndex((r) => r && r[0] === '=HYPERLINK("x")') + 1;
ok(hlRow > 1 && exSheet.formatAt(hlRow, 1) === '@', 'имя с «=» в ведомости не станет формулой', hlRow);
ok(exSheet.formatAt(2, 4) === '#,##0.00' && exSheet.formatAt(2, 5) === '0' && exSheet.formatAt(2, 6) === '#,##0.00', 'ставка и часы — 0.00, смены — целые');
ok([7, 8, 9, 10, 11, 12].every((c) => exSheet.formatAt(2, c) === '#,##0'), 'деньги в ведомости без висящего разделителя');
ok(!JSON.stringify(exSheet.fmt).includes('#,##0.##'), 'формата «#,##0.##» больше нет');

// Секреты не в листах
ok(!JSON.stringify(sheets.map((s) => s.data)).includes(props.smena_adminHash), 'хеш пароля не попал в листы');
ok(post({ action: 'payroll', token: 'x.y', from: '2026-11-01', to: '2026-11-30' }).code === 'auth', 'без токена — отказ');
ok(post({ action: 'nope' }).code === 'bad', 'неизвестное действие');
ok(JSON.parse(context.doPost({ postData: { contents: '{' } }).text).code === 'bad', 'кривой JSON');

// Блокировки входа: чужие логины не закрывают вход админу, resetPassword снимает все блокировки
const untilThrottle = (body) => { for (let i = 0; i < 200; i++) if (post(body(i)).code === 'throttle') return true; return false; };
ok(untilThrottle((i) => ({ action: 'adminLogin', login: 'guess' + i, password: 'wrong-pass' })), 'перебор чужих логинов упирается в ограничение');
ok(post({ action: 'adminLogin', login: 'admin', password: pass }).ok, 'перебор чужих логинов не закрывает вход админу');
ok(untilThrottle((i) => ({ action: 'adminLogin', login: 'admin', password: 'wrong-' + i })), 'неверный пароль админа упирается в ограничение');
ok(post({ action: 'adminLogin', login: 'admin', password: pass }).code === 'throttle', 'во время блокировки не пускает и с верным паролем');
const wrongPin = ['000000', '111111', '222222'].find((p) => p !== s1.data.pin && p !== s2.data.pin);
ok(untilThrottle(() => ({ action: 'login', pin: wrongPin })), 'перебор кодов упирается в ограничение');
ok(post({ action: 'login', pin: s2.data.pin }).code === 'throttle', 'во время блокировки код не принимается');

// resetPassword
context.resetPassword();
const newPass = (logs[logs.length - 1].match(/новый пароль: ([A-Z0-9-]+)$/) || [])[1];
ok(lockKeys.every((k) => props[k] === '[]'), 'resetPassword снимает блокировки входа', lockKeys.map((k) => props[k]));
ok(post({ action: 'adminInit', token: T }).code === 'auth', 'после сброса пароля старый вход не действует');
const admin2 = post({ action: 'adminLogin', login: 'admin', password: newPass });
ok(admin2.ok, 'новый пароль подходит', admin2);
ok(post({ action: 'login', pin: s2.data.pin }).ok, 'после resetPassword работник снова входит по коду');

// Заголовок листа короче схемы (лист от старой версии): недостающие названия дописываются, свои — остаются
const T2 = admin2.data.token;
const staffSheet = ss.getSheetByName('Сотрудники');
const staffHeads = context.SmenaCore.SCHEMA.staff.heads;
staffSheet.data[0].splice(staffHeads.length - 2);
staffSheet.fmt.forEach((r) => { if (r) r.splice(staffHeads.length - 2); });
staffSheet.data[0][3] = 'Телефон (моб.)';
const init2 = post({ action: 'adminInit', token: T2 });
ok(init2.ok && init2.data.staff.length === 2, 'данные читаются при коротком заголовке', init2);
ok(staffHeads.every((h, j) => staffSheet.data[0][j] === (j === 3 ? 'Телефон (моб.)' : h)), 'недостающие названия колонок дописаны из схемы', staffSheet.data[0]);
ok(staffSheet.formatAt(5, staffHeads.length) === '@' && staffSheet.formatAt(5, staffHeads.length - 1) === '@', 'новые колонки — текстом');

// Лист очищен целиком вместе с заголовком: заголовок восстанавливается, первая запись — во второй строке
staffSheet.clear();
const s3 = post({ action: 'saveStaff', token: T2, staff: { name: 'Айгуль', payType: 'hour', rate: 250 } });
ok(s3.ok && staffSheet.data[0][1] === 'Имя' && staffSheet.getLastRow() === 2, 'после очистки листа заголовок на месте, сотрудник во второй строке', staffSheet.data.slice(0, 3));
ok(post({ action: 'login', pin: s3.data.pin }).ok, 'сотрудник после очистки листа входит по коду');
const init3 = post({ action: 'adminInit', token: T2 });
ok(init3.ok && init3.data.staff.length === 1 && init3.data.staff[0].name === 'Айгуль', 'сотрудник после очистки листа виден в списке', init3.data && init3.data.staff);

// Строку заголовка удалили, наверх поднялась смена: названия в неё не вписываются
const shiftSheet = ss.getSheetByName('График');
shiftSheet.data.shift(); shiftSheet.fmt.shift();
const firstShiftRow = JSON.stringify(shiftSheet.data[0]);
const rng2 = post({ action: 'range', token: T2, from: '2026-11-01', to: '2026-11-30' });
ok(rng2.ok && JSON.stringify(shiftSheet.data[0]) === firstShiftRow, 'данные в первой строке не принимаются за заголовок', shiftSheet.data[0]);

// Команды и колонка teamId на старых листах
{
  const sh = ss.getSheetByName('Сотрудники');
  const heads = context.SmenaCore.SCHEMA.staff.heads, O = heads.length - 1; // индекс teamId (столбец O)
  // Владелец удалил пустые столбцы справа: лист уже, чем схема — столбцы дорисовываются, всё читается
  sh.data.forEach((r) => { if (r) r.length = Math.min(r.length, O); });
  sh.setMaxColumns(O);
  const i1 = post({ action: 'adminInit', token: T2 });
  ok(i1.ok && sh.getMaxColumns() >= heads.length, 'узкий лист: столбцы дорисованы, данные читаются', i1.error);
  ok(sh.data[0][O] === heads[O], 'узкий лист: заголовок «Команда» дописан');
  // Старый лист (флага ширины нет), в столбце O — своя колонка владельца
  delete props.smena_width_staff;
  sh.data[0][O] = 'Telegram';
  const r2 = sh.data.findIndex((r, i) => i > 0 && r && r[0]);
  sh.data[r2][O] = '@ivan';
  sh.fmt[r2] = sh.fmt[r2] || []; sh.fmt[r2][O] = 'General';
  const i2 = post({ action: 'adminInit', token: T2 });
  ok(i2.ok && !i2.data.settings.teamsList && /Команды выключены/.test(i2.data.settings.teamsOff), 'своя колонка в O: команды выключены с понятной причиной', i2.data && i2.data.settings);
  ok(i2.data.staff.every((x) => x.teamId === ''), 'своя колонка в O: её значения не считаются командой');
  const sid = sh.data[r2][0];
  ok(post({ action: 'resetPin', token: T2, id: sid }).ok, 'своя колонка в O: правка сотрудника работает');
  ok(sh.data[r2][O] === '@ivan' && sh.fmt[r2][O] === 'General' && sh.data[0][O] === 'Telegram', 'своя колонка в O: значение и формат владельца не тронуты', [sh.data[r2][O], sh.fmt[r2][O]]);
  ok(/Команды выключены/.test(post({ action: 'saveTeam', token: T2, team: { name: 'Точка 1' } }).error), 'своя колонка в O: saveTeam отвечает причиной');
  // Владелец перенёс колонку правее: команды включаются, после этого заголовок можно переименовать
  sh.data.forEach((r) => { if (r) r[O] = ''; });
  const i3 = post({ action: 'adminInit', token: T2 });
  ok(i3.ok && Array.isArray(i3.data.settings.teamsList) && sh.data[0][O] === heads[O] && props.smena_width_staff === String(heads.length), 'столбец освобождён: команды включены, заголовок дописан, ширина запомнена');
  const tm = post({ action: 'saveTeam', token: T2, team: { name: 'Точка 1' }, add: [sid] });
  ok(tm.ok && sh.data[r2][O] === tm.data.team.id, 'команда записана в столбец O', tm.error);
  sh.data[0][O] = 'Точка';
  const i4 = post({ action: 'adminInit', token: T2 });
  ok(i4.ok && i4.data.settings.teamsList.length === 1 && i4.data.staff.find((x) => x.id === sid).teamId === tm.data.team.id, 'переименованный заголовок «Команда» не выключает команды');
  // Лист ведомости по команде — с названием команды в имени
  const ex3 = post({ action: 'exportSheet', token: T2, from: '2026-11-01', to: '2026-11-30', staffIds: [sid], label: 'Точка 1' });
  ok(ex3.ok && /— Точка 1$/.test(ex3.data.sheetName), 'лист ведомости по команде', ex3.data);
}

console.log(`\nТесты Apps Script: пройдено ${passed}, ошибок ${failed}`);
process.exit(failed ? 1 : 0);
