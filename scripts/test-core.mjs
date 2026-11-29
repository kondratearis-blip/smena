// Тесты ядра «Смены»: node scripts/test-core.mjs
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
const require = createRequire(import.meta.url);
const Core = require('../js/core.js');
const U = Core.util;

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; } else { failed++; console.log('✗', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b }); }

// Время под контролем: 13.11.2026 (пятница) 10:00 по Бишкеку
const TZ = 360;
let NOW = U.toUtcMs('2026-11-13', '10:00', TZ);
const store = Core.memoryStore({});
const core = Core.createCore(store, { now: () => NOW, randomBytes: (n) => Array.from(randomBytes(n)) });
const call = (action, payload = {}) => core.handle(Object.assign({ action }, payload));
const must = (action, payload) => { const r = call(action, payload); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };

// SHA-256
eq(U.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256 abc');
eq(U.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'sha256 пустая строка');
eq(U.b64urlDecode(U.b64urlEncode('https://script.google.com/macros/s/AKfy/exec?a=б')), 'https://script.google.com/macros/s/AKfy/exec?a=б', 'base64url туда-обратно');

// Даты
eq(U.dayIndex('2026-11-13'), 4, 'пятница = 4');
eq(U.mondayOf('2026-11-15'), '2026-11-09', 'понедельник недели');
eq(U.periodOf('2026-11-20', 'half'), { from: '2026-11-16', to: '2026-11-30' }, 'вторая половина месяца');
eq(U.localDate(U.toUtcMs('2026-11-13', '23:30', TZ), TZ), '2026-11-13', 'местная дата поздним вечером');
eq(U.shiftHours({ date: '2026-11-13', start: '22:00', end: '06:00', breakMin: '30' }, TZ), 7.5, 'ночная смена 22–06 минус 30 мин');

// Вход администратора
ok(!call('adminLogin', { password: 'x' }).ok, 'без setup войти нельзя');
core.setAdminPassword('secret123');
ok(!call('adminLogin', { login: 'admin', password: 'wrong' }).ok, 'неверный пароль');
ok(!call('adminLogin', { login: 'boss', password: 'secret123' }).ok, 'неверный логин');
ok(!call('adminLogin', { password: 'secret123' }).ok, 'без логина нельзя');
eq(call('adminLogin', { login: 'boss', password: 'secret123' }).error, 'Неверный логин или пароль', 'ошибка не выдаёт, что неверно');
const admin = must('adminLogin', { login: ' Admin ', password: 'secret123' }).token;
eq(must('adminInit', { token: admin }).adminLogin, 'admin', 'логин по умолчанию admin, регистр и пробелы не важны');
ok(call('adminInit', { token: admin }).ok, 'админ видит данные');
ok(!call('adminInit', { token: admin.slice(0, -2) + 'xx' }).ok, 'подделанный токен отклонён');
ok(!call('adminInit', {}).ok, 'без токена — нет доступа');

// Сотрудники
const a = must('saveStaff', { token: admin, staff: { name: 'Айгерим', position: 'Бариста', payType: 'hour', rate: 200 } });
ok(/^\d{6}$/.test(a.pin), 'выдан 6-значный код');
const b = must('saveStaff', { token: admin, staff: { name: 'Бакыт', position: 'Повар', payType: 'shift', rate: 1500 } });
const c = must('saveStaff', { token: admin, staff: { name: 'Чынара', position: 'Управляющая', payType: 'month', rate: 30000, startDate: '2026-11-01' } });
ok(a.pin !== b.pin && b.pin !== c.pin, 'коды разные');
eq([a.staff.startDate, a.staff.archivedAt, c.staff.startDate], ['2026-11-13', '', '2026-11-01'], '«Работает с»: по умолчанию сегодня, можно указать');
ok(!call('saveStaff', { token: admin, staff: { name: 'Дана', startDate: '01.11.2026' } }).ok, 'неверная дата «Работает с» — ошибка');
ok(!JSON.stringify(must('adminInit', { token: admin }).staff).includes('pinHash'), 'хеш кода не уходит в браузер');

// Вход работника
ok(!call('login', { pin: '12345' }).ok, 'короткий код отклонён');
const wa = must('login', { pin: a.pin });
ok(wa.role === 'worker' && wa.worker.staff.name === 'Айгерим', 'работник вошёл');
ok(!call('adminInit', { token: wa.token }).ok, 'работник не попадает в админку');

// Смена в графике сегодня 09:00–18:00, перерыв 60
must('saveShift', { token: admin, shift: { staffId: a.staff.id, date: '2026-11-13', start: '09:00', end: '18:00', breakMin: 60 } });
ok(!call('saveShift', { token: admin, shift: { staffId: a.staff.id, date: '2026-11-13', start: '09:00', end: '09:30', breakMin: 60 } }).ok, 'перерыв длиннее смены — ошибка');

// Отметка прихода в 09:20 (опоздание 20 мин при льготе 5)
NOW = U.toUtcMs('2026-11-13', '09:20', TZ);
let me = must('clockIn', { token: wa.token });
ok(me.open && me.open.inAt.startsWith('2026-11-13T09:20'), 'приход записан по местному времени', me.open);
ok(!call('clockIn', { token: wa.token }).ok, 'второй приход подряд нельзя');
NOW = U.toUtcMs('2026-11-13', '18:20', TZ);
me = must('clockOut', { token: wa.token });
ok(!me.open, 'смена закрыта');

let pr = must('payroll', { token: admin, from: '2026-11-01', to: '2026-11-30' });
let ra = pr.rows.find((r) => r.staffId === a.staff.id);
eq(ra.hours, 8, '9 ч минус перерыв 1 ч = 8 ч');
eq(ra.base, 1600, '8 ч × 200 = 1600');
eq(ra.lateCount, 1, 'одно опоздание');
const day13 = ra.days.find((d) => d.date === '2026-11-13');
eq(day13.lateMin, 20, 'опоздание 20 мин');

// Начисления
must('saveAdjustment', { token: admin, adjustment: { staffId: a.staff.id, date: '2026-11-13', type: 'bonus', amount: 500 } });
must('saveAdjustment', { token: admin, adjustment: { staffId: a.staff.id, date: '2026-11-13', type: 'fine', amount: 200 } });
must('saveAdjustment', { token: admin, adjustment: { staffId: a.staff.id, date: '2026-11-10', type: 'advance', amount: 1000 } });
ra = must('payroll', { token: admin, from: '2026-11-01', to: '2026-11-30' }).rows.find((r) => r.staffId === a.staff.id);
eq([ra.total, ra.paid, ra.due], [1900, 1000, 900], 'начислено 1600+500−200, выдано 1000, к выплате 900');
const po = must('payOut', { token: admin, staffId: a.staff.id, from: '2026-11-01', to: '2026-11-30', amount: 900 });
eq(po.payroll.rows.find((r) => r.staffId === a.staff.id).due, 0, 'после выплаты долг 0');

// Оплата за смену: две ручные отметки
must('saveEntry', { token: admin, entry: { staffId: b.staff.id, date: '2026-11-11', inTime: '10:00', outTime: '20:00' } });
must('saveEntry', { token: admin, entry: { staffId: b.staff.id, date: '2026-11-12', inTime: '22:00', outTime: '04:00' } });
const rb = must('payroll', { token: admin, from: '2026-11-01', to: '2026-11-30' }).rows.find((r) => r.staffId === b.staff.id);
eq([rb.shifts, rb.base, rb.hours], [2, 3000, 16], 'за смену: 2 × 1500, ночная 22–04 = 6 ч');

// Оклад: 4 смены по графику на неделе 9–15 ноября, отработано 2 из них
['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'].forEach((d) => must('saveShift', { token: admin, shift: { staffId: c.staff.id, date: d, start: '09:00', end: '18:00', breakMin: 0 } }));
must('saveEntry', { token: admin, entry: { staffId: c.staff.id, date: '2026-11-09', inTime: '09:00', outTime: '18:00' } });
must('saveEntry', { token: admin, entry: { staffId: c.staff.id, date: '2026-11-10', inTime: '09:00', outTime: '18:00' } });
const rc = must('payroll', { token: admin, from: '2026-11-01', to: '2026-11-30' }).rows.find((r) => r.staffId === c.staff.id);
eq(rc.base, 15000, 'оклад 30000 × 2/4 смен = 15000');

// Источник часов «по графику» — для оклада и часов
must('saveSettings', { token: admin, settings: { hoursSource: 'mixed' } });
const rcm = must('payroll', { token: admin, from: '2026-11-01', to: '2026-11-30' }).rows.find((r) => r.staffId === c.staff.id);
eq(rcm.shifts, 4, 'смешанный режим: прошедшие дни без отметок — по графику');
must('saveSettings', { token: admin, settings: { hoursSource: 'actual' } });

// Округление до 15 минут
must('saveSettings', { token: admin, settings: { roundMinutes: 15, deductBreak: '0' } });
must('saveEntry', { token: admin, entry: { staffId: a.staff.id, date: '2026-11-05', inTime: '10:00', outTime: '12:08' } });
const r5 = must('payroll', { token: admin, from: '2026-11-05', to: '2026-11-05' }).rows.find((r) => r.staffId === a.staff.id);
eq(r5.hours, 2.25, '2 ч 08 мин → 2,25 ч при округлении до 15');
must('saveSettings', { token: admin, settings: { roundMinutes: 0, deductBreak: '1' } });

// Копирование недели
const cw = must('copyWeek', { token: admin, from: '2026-11-09', to: '2026-11-16' });
eq(cw.shifts.length, 5, 'скопировано 5 смен (4 оклад + 1 бариста)');
const cw2 = must('copyWeek', { token: admin, from: '2026-11-09', to: '2026-11-16' });
eq(cw2.shifts.length, 0, 'повторное копирование не дублирует');
const cw3 = must('copyWeek', { token: admin, from: '2026-11-09', to: '2026-11-16', replace: true });
eq([cw3.removed.length, cw3.shifts.length], [5, 5], 'копирование с заменой');

// Геозона
must('saveSettings', { token: admin, settings: { geoLat: '42.8746', geoLng: '74.5698', geoRadius: 200 } });
NOW = U.toUtcMs('2026-11-14', '09:00', TZ);
let g = call('clockIn', { token: wa.token });
ok(!g.ok && g.code === 'geo', 'без геолокации отметка не проходит');
g = call('clockIn', { token: wa.token, geo: { lat: 42.90, lng: 74.60, acc: 20 } });
ok(!g.ok && /км/.test(g.error), 'далеко — отказ с расстоянием', g.error);
g = call('clockIn', { token: wa.token, geo: { lat: 42.8750, lng: 74.5700, acc: 15 } });
ok(g.ok, 'рядом — отметка проходит');
must('saveSettings', { token: admin, settings: { geoRadius: 0 } });

// Забытая смена (без графика): через 27 часов она «зависла», можно начать новую
NOW = U.toUtcMs('2026-11-15', '12:00', TZ);
me = must('me', { token: wa.token });
ok(!me.open && me.stale, 'незакрытая смена старше 26 ч помечена');
ok(call('clockIn', { token: wa.token }).ok, 'после зависшей можно начать новую');
const dash = must('dashboard', { token: admin });
ok(dash.stale.length === 1 && dash.onShift.length === 1, 'главная: 1 на смене, 1 незакрытая');

// Новый код разлогинивает старый вход
const rp = must('resetPin', { token: admin, id: a.staff.id });
ok(!call('me', { token: wa.token }).ok, 'старый токен работника больше не действует');
ok(must('login', { pin: rp.pin }).role === 'worker', 'вход по новому коду');
ok(!call('login', { pin: a.pin }).ok, 'старый код не подходит');

// Архив закрывает вход
must('archiveStaff', { token: admin, id: b.staff.id, active: false });
ok(!call('login', { pin: b.pin }).ok, 'сотрудник в архиве не входит');

// Смена пароля админа
ok(!call('changeCredentials', { token: admin, oldPassword: 'nope', newLogin: 'bos111' }).ok, 'без текущего пароля логин не меняется');
ok(!call('changeCredentials', { token: admin, oldPassword: 'secret123', newLogin: 'ab' }).ok, 'слишком короткий логин');
ok(!call('changeCredentials', { token: admin, oldPassword: 'secret123' }).ok, 'нечего менять — ошибка');
// Новый логин + слишком длинный пароль: ошибка до любой записи, логин и вход прежние
const longPw = call('changeCredentials', { token: admin, oldPassword: 'secret123', newLogin: 'longpw1', newPassword: 'a'.repeat(129) });
eq([longPw.ok, longPw.error, core.adminLoginName()], [false, 'Пароль — не длиннее 128 символов', 'admin'], 'пароль длиннее 128 — отказ, логин не сменён');
ok(call('adminInit', { token: admin }).ok, 'после отказа старый токен работает (версия админа не выросла)');
ok(call('adminLogin', { login: 'admin', password: 'secret123' }).ok, 'после отказа прежний логин и пароль входят');
const np = must('changeCredentials', { token: admin, oldPassword: 'secret123', newLogin: 'Bos111', newPassword: 'newpass77' });
eq(np.login, 'bos111', 'логин сохранён в нижнем регистре');
ok(!call('adminInit', { token: admin }).ok, 'старый токен админа отозван');
ok(call('adminInit', { token: np.token }).ok, 'новый токен работает');
ok(!call('adminLogin', { login: 'admin', password: 'newpass77' }).ok, 'старый логин больше не подходит');
ok(call('adminLogin', { login: 'BOS111', password: 'newpass77' }).ok, 'вход по новому логину и паролю');
ok(!call('changeCredentials', { token: np.token, oldPassword: 'newpass77', newLogin: 'bos111', newPassword: '' }).ok, 'тот же логин без нового пароля — ошибка');

// Ограничение попыток
let lastCode = '';
for (let i = 0; i < 12; i++) lastCode = call('login', { pin: '000001' }).code;
eq(lastCode, 'throttle', 'после 10 ошибок — пауза');

// Работник не видит денег, если так настроено
must('saveSettings', { token: np.token, settings: { workerSeesMoney: '0' } });
NOW += 11 * 60000;
const w2 = must('login', { pin: rp.pin });
ok(!('summary' in w2.worker), 'деньги скрыты от работника');
ok(!('rate' in w2.worker.staff) && !('note' in w2.worker.staff) && !('phone' in w2.worker.staff), 'в кабинете нет ставки, заметки и телефона');
const mm = must('myMonth', { token: w2.token, month: '2026-11' });
ok(mm.row.base === undefined && mm.row.hours > 0, 'в месяце видны часы, но не суммы');

/* ---------------- Исправления по ревью: отдельные установки на каждый сценарий ---------------- */
function fresh(settings) {
  const s = Core.memoryStore({});
  const k = Core.createCore(s, { now: () => NOW, randomBytes: (n) => Array.from(randomBytes(n)) });
  k.setAdminPassword('secret123');
  const cl = (action, payload = {}) => k.handle(Object.assign({ action }, payload));
  const mu = (action, payload) => { const r = cl(action, payload); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  const adm = mu('adminLogin', { login: 'admin', password: 'secret123' }).token;
  if (settings) mu('saveSettings', { token: adm, settings });
  return { store: s, call: cl, must: mu, admin: adm };
}
const ms = (d, t) => U.toUtcMs(d, t, TZ);
const at = (d, t) => U.isoLocal(ms(d, t), TZ);
const ST = Object.assign({}, Core.DEFAULTS);
const NOV = ['2026-11-01', '2026-11-30'];
const sh = (id, staffId, date, start, end, breakMin = 0) => ({ id, staffId, date, start, end, breakMin: String(breakMin) });
const en = (id, staffId, date, inAt, outAt = '') => ({ id, staffId, date, inAt, outAt });

// Оклад: только дни, когда человек работал в компании
{
  const days = ['20', '21', '22', '23', '24', '25', '26', '27'].map((d) => '2026-11-' + d);
  const staff = { id: 'm1', name: 'Новенький', payType: 'month', rate: '30000', active: '1', startDate: '2026-11-20', archivedAt: '' };
  const shifts = days.map((d, i) => sh('s' + i, 'm1', d, '09:00', '18:00'));
  const entries = days.map((d, i) => en('e' + i, 'm1', d, at(d, '09:00'), at(d, '18:00')));
  const now28 = ms('2026-11-28', '10:00');
  const r = Core.payrollRow(staff, NOV[0], NOV[1], shifts, entries, [], ST, now28);
  eq([r.shifts, r.plannedShifts, r.base], [8, 8, 11000], 'принят 20-го, 8 из 8 смен: 30000 × 11/30 = 11000, а не весь оклад');
  eq(Core.payrollRow(Object.assign({}, staff, { startDate: '' }), NOV[0], NOV[1], shifts, entries, [], ST, now28).base, 30000, 'без «Работает с» (старые записи) — без ограничения');
  eq(Core.payrollRow(staff, NOV[0], NOV[1], [], [], [], ST, now28).base, 9000, 'без графика: оклад с 20-го по сегодня (9 дней)');
  eq(Core.payrollRow(staff, '2026-11-01', '2026-11-15', [], [], [], ST, now28).base, 0, 'период до «Работает с» — оклад 0');

  const gone = { id: 'm2', name: 'Ушедший', payType: 'month', rate: '30000', active: '0', startDate: '2026-10-01', archivedAt: '2026-11-10' };
  const now13 = ms('2026-11-13', '10:00');
  eq(Core.payrollRow(gone, NOV[0], NOV[1], [], [], [], ST, now13).base, 10000, 'в архиве с 10-го: оклад по 10-е включительно');
  const gShifts = ['09', '10', '11', '12'].map((d, i) => sh('g' + i, 'm2', '2026-11-' + d, '09:00', '18:00'));
  const gEntries = ['09', '10'].map((d, i) => en('ge' + i, 'm2', '2026-11-' + d, at('2026-11-' + d, '09:00'), at('2026-11-' + d, '18:00')));
  eq(Core.payrollRow(gone, NOV[0], NOV[1], gShifts, gEntries, [], ST, now13).base, 10000, 'смены в графике после ухода не режут долю: 2 из 2 до 10-го');
  eq(Core.payrollRow(gone, '2026-12-01', '2026-12-31', [], [], [], ST, ms('2026-12-20', '10:00')).base, 0, 'после месяца ухода оклад 0');

  const legacy = { id: 'm3', name: 'Старый архив', payType: 'month', rate: '30000', active: '0' };
  eq(Core.payrollRow(legacy, NOV[0], NOV[1], [], [], [], ST, now13).base, 0, 'старая запись архива без даты и без смен — оклад 0');
  const lEntries = [en('le', 'm3', '2026-11-02', at('2026-11-02', '09:00'), at('2026-11-02', '18:00'))];
  ok(Core.payrollRow(legacy, NOV[0], NOV[1], [], lEntries, [], ST, now13).base > 0, 'старая запись архива со сменой в периоде — оклад считается');
}

// Архив и возврат: дата ухода; старый архив без смен не попадает в ведомость
{
  NOW = ms('2026-11-13', '10:00');
  const f = fresh();
  const m = f.must('saveStaff', { token: f.admin, staff: { name: 'Оклад', payType: 'month', rate: 30000, startDate: '2026-11-01' } });
  eq(f.must('archiveStaff', { token: f.admin, id: m.staff.id, active: false }).staff.archivedAt, '2026-11-13', 'архив: «В архиве с» = сегодня');
  NOW = ms('2026-11-20', '10:00');
  eq(f.must('archiveStaff', { token: f.admin, id: m.staff.id, active: false }).staff.archivedAt, '2026-11-13', 'повторная архивация не сдвигает дату');
  eq(f.must('payroll', { token: f.admin, from: NOV[0], to: NOV[1] }).rows.find((r) => r.staffId === m.staff.id).base, 13000, 'ведомость: оклад по дату ухода');
  eq(f.must('archiveStaff', { token: f.admin, id: m.staff.id, active: true }).staff.archivedAt, '', 'возврат из архива очищает дату');
  const ed = f.must('saveStaff', { token: f.admin, staff: { id: m.staff.id, name: 'Оклад', payType: 'month', rate: 30000 } });
  eq(ed.staff.startDate, '2026-11-01', 'правка без поля «Работает с» его не стирает');
  f.store.insert('staff', { id: 'old', name: 'Старый', payType: 'month', rate: '30000', active: '0', pinHash: 'x', pinVersion: '2' });
  ok(!f.must('payroll', { token: f.admin, from: NOV[0], to: NOV[1] }).rows.some((r) => r.staffId === 'old'), 'старый архив без смен не висит в ведомости');
  const st = f.must('adminInit', { token: f.admin }).staff.find((s) => s.id === 'old');
  eq([st.startDate, st.archivedAt], ['', ''], 'у старых записей поля пустые, а не undefined');
}

// Зависшие смены: порог 16 ч и конец смены по графику + 2 ч
{
  eq(Core.DEFAULTS.staleHours, '16', 'порог по умолчанию 16 ч');
  const e = en('x', 'p', '2026-11-13', at('2026-11-13', '09:00'));
  const day = sh('d', 'p', '2026-11-13', '09:00', '09:00', 120);
  const st16 = Object.assign({}, ST, { staleHours: '16' });
  ok(Core.entryStale(e, [], st16, ms('2026-11-14', '02:00')), 'без графика: 17 ч при пороге 16 — зависла');
  ok(!Core.entryStale(e, [day], st16, ms('2026-11-14', '10:30')), 'сутки по графику: до конца + 2 ч не зависла');
  ok(Core.entryStale(e, [day], st16, ms('2026-11-14', '11:30')), 'после конца суток + 2 ч — зависла');
  ok(Core.entryStale(e, [Object.assign({}, day, { date: '2026-11-12' })], st16, ms('2026-11-14', '02:00')), 'смена другой даты срок не продлевает');
  ok(!Core.entryStale(e, [], ST, ms('2026-11-14', '00:30')), 'по умолчанию через 15,5 ч ещё не зависла');
  ok(Core.entryStale(e, [], ST, ms('2026-11-14', '01:30')), 'забыл закрыть смену 09:00 — к утру зависла и не мешает новой');
  ok(!Core.entryStale(Object.assign({}, e, { outAt: at('2026-11-13', '18:00') }), [], ST, ms('2026-11-20', '10:00')), 'закрытая не зависает');
  ok(Core.entryStale(Object.assign({}, e, { inAt: '09:15' }), [], ST, ms('2026-11-13', '10:00')), 'испорченное время прихода — не «идёт»');
}

// Сутки 09:00–09:00: закрыть смену можно и при старом пороге 16 ч
{
  NOW = ms('2026-11-13', '08:00');
  const f = fresh({ staleHours: 16 });
  const s = f.must('saveStaff', { token: f.admin, staff: { name: 'Охранник', payType: 'shift', rate: 3000 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: s.staff.id, date: '2026-11-13', start: '09:00', end: '09:00', breakMin: 120 } });
  const w = f.must('login', { pin: s.pin }).token;
  NOW = ms('2026-11-13', '09:00');
  f.must('clockIn', { token: w });
  NOW = ms('2026-11-14', '05:00'); // 20 ч на смене
  let me = f.must('me', { token: w });
  ok(me.open && !me.stale, 'сутки: через 20 ч смена всё ещё идёт');
  ok(!f.call('clockIn', { token: w }).ok, 'сутки: второй приход посреди смены нельзя');
  const d = f.must('dashboard', { token: f.admin });
  ok(d.onShift.length === 1 && d.stale.length === 0, 'главная: на смене, а не «не закрыл»');
  NOW = ms('2026-11-14', '09:00');
  me = f.must('clockOut', { token: w });
  ok(!me.open && !me.stale, 'сутки: уход через 24 ч отмечен');
  const r = f.must('payroll', { token: f.admin, from: NOV[0], to: NOV[1] }).rows[0];
  eq([r.shifts, r.hours, r.openCount], [1, 22, 0], 'сутки: 24 ч минус перерыв 2 ч, одна смена');
}

// Ночная смена: отметка прихода — дата смены по графику
{
  NOW = ms('2026-11-10', '12:00');
  const f = fresh({ hoursSource: 'mixed' });
  const s = f.must('saveStaff', { token: f.admin, staff: { name: 'Ночной', payType: 'hour', rate: 100 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: s.staff.id, date: '2026-11-10', start: '23:00', end: '07:00', breakMin: 0 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: s.staff.id, date: '2026-11-12', start: '00:00', end: '08:00', breakMin: 0 } });
  const w = f.must('login', { pin: s.pin }).token;
  NOW = ms('2026-11-11', '00:10'); // опоздал на 70 мин, уже после полуночи
  let me = f.must('clockIn', { token: w });
  eq(me.open.date, '2026-11-10', 'опоздание после полуночи: отметка на дату смены');
  const d = f.must('dashboard', { token: f.admin }).plan.find((p) => p.staffId === s.staff.id);
  eq([d.status, d.lateMin], ['working', 70], 'главная: работает, опоздал на 70 мин');
  NOW = ms('2026-11-11', '07:00');
  f.must('clockOut', { token: w });
  NOW = ms('2026-11-11', '23:30'); // на 30 мин раньше смены с 00:00
  me = f.must('clockIn', { token: w });
  eq(me.open.date, '2026-11-12', 'ранний приход перед сменой с 00:00: отметка на дату смены');
  NOW = ms('2026-11-12', '08:00');
  f.must('clockOut', { token: w });
  NOW = ms('2026-11-13', '10:00');
  const r = f.must('payroll', { token: f.admin, from: '2026-11-10', to: '2026-11-12' }).rows[0];
  eq([r.shifts, r.hours, r.lateCount, r.lateMin], [2, 15.33, 1, 70], 'смешанный режим: 2 смены, 6,83 + 8,5 ч, без двойной оплаты; опоздание учтено');
  NOW = ms('2026-11-13', '15:00');
  me = f.must('clockIn', { token: w });
  eq(me.open.date, '2026-11-13', 'без смены в графике — местная дата');
}

// Перерыв, взятый уходом и приходом, не вычитается второй раз
{
  const st = Object.assign({}, ST, { deductBreak: '1' });
  const now = ms('2026-11-14', '10:00');
  const p = { id: 'h1', name: 'Почасовой', payType: 'hour', rate: '100', active: '1' };
  const d = '2026-11-13';
  const one = [sh('a', 'h1', d, '09:00', '18:00', 60)];
  const hours = (shifts, entries) => Core.payrollRow(p, d, d, shifts, entries, [], st, now).hours;
  eq(hours(one, [en('1', 'h1', d, at(d, '09:00'), at(d, '13:00')), en('2', 'h1', d, at(d, '14:00'), at(d, '18:00'))]), 8, 'ушёл на обед с отметкой: 8 ч, а не 7');
  eq(hours(one, [en('1', 'h1', d, at(d, '09:00'), at(d, '18:00'))]), 8, 'без отметки обеда: перерыв вычитается, 8 ч');
  eq(hours(one, [en('1', 'h1', d, at(d, '09:00'), at(d, '13:00')), en('2', 'h1', d, at(d, '13:30'), at(d, '18:00'))]), 8, 'обед 30 мин с отметкой: вычитаются оставшиеся 30 мин');
  const split = [sh('a', 'h1', d, '09:00', '15:00', 30), sh('b', 'h1', d, '17:00', '23:00', 30)];
  eq(hours(split, [en('1', 'h1', d, at(d, '09:00'), at(d, '15:00')), en('2', 'h1', d, at(d, '17:00'), at(d, '23:00'))]), 11, 'две смены в день: промежуток между ними — не перерыв');
}

// Испорченное руками время отметки не ломает итоги
{
  const p = { id: 'b1', name: 'Ручной', payType: 'hour', rate: '100', active: '1' };
  const entries = [
    en('1', 'b1', '2026-11-05', '09:15', at('2026-11-05', '18:00')),
    en('2', 'b1', '2026-11-06', '06.11.2026 09:00', '06.11.2026 18:00'),
    en('3', 'b1', '2026-11-07', at('2026-11-07', '09:00'), at('2026-11-07', '17:00'))
  ];
  const shifts = [sh('a', 'b1', '2026-11-05', '09:00', '18:00')];
  const r = Core.payrollRow(p, NOV[0], NOV[1], shifts, entries, [], Object.assign({}, ST, { deductBreak: '0' }), ms('2026-11-13', '10:00'));
  eq([r.hours, r.base, r.total, r.due, r.lateMin], [8, 800, 800, 800, 0], 'испорченные отметки не дают ни NaN, ни тысяч часов');
  const d5 = r.days.find((x) => x.date === '2026-11-05');
  ok(d5.bad && d5.stale && r.openCount === 2, 'день с испорченной отметкой помечен для исправления');

  NOW = ms('2026-11-13', '10:00');
  const f = fresh();
  const s = f.must('saveStaff', { token: f.admin, staff: { name: 'Ручной', payType: 'hour', rate: 100 } });
  const w = f.must('login', { pin: s.pin }).token;
  f.store.insert('entries', { id: 'bad', staffId: s.staff.id, staffName: 'Ручной', date: '2026-11-13', inAt: '09:15', outAt: '', source: 'admin' });
  ok(f.call('clockIn', { token: w }).ok, 'испорченная незакрытая отметка не мешает начать смену');
  const dash = f.must('dashboard', { token: f.admin });
  ok(!JSON.stringify(dash).includes('null') && dash.stale.some((x) => x.entry.id === 'bad'), 'главная без NaN, испорченная отметка — в «не закрыл»');
}

// Главная: статусы двух смен в день и ночной смены с ранним уходом
{
  NOW = ms('2026-11-12', '12:00');
  const f = fresh();
  const n = f.must('saveStaff', { token: f.admin, staff: { name: 'Ночь', payType: 'hour', rate: 100 } });
  const s = f.must('saveStaff', { token: f.admin, staff: { name: 'Двойная', payType: 'hour', rate: 100 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: n.staff.id, date: '2026-11-12', start: '22:00', end: '08:00', breakMin: 0 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: s.staff.id, date: '2026-11-13', start: '09:00', end: '13:00', breakMin: 0 } });
  f.must('saveShift', { token: f.admin, shift: { staffId: s.staff.id, date: '2026-11-13', start: '17:00', end: '21:00', breakMin: 0 } });
  NOW = ms('2026-11-13', '06:30');
  f.must('saveEntry', { token: f.admin, entry: { staffId: n.staff.id, date: '2026-11-12', inTime: '22:00', outTime: '06:00' } });
  const status = (staffId, start) => f.must('dashboard', { token: f.admin }).plan.find((p) => p.staffId === staffId && p.shift.start === start);
  eq(status(n.staff.id, '22:00').status, 'done', 'ушёл с ночной смены раньше: «отработал», а не «опаздывает»');
  NOW = ms('2026-11-13', '14:00');
  f.must('saveEntry', { token: f.admin, entry: { staffId: s.staff.id, date: '2026-11-13', inTime: '09:00', outTime: '13:00' } });
  NOW = ms('2026-11-13', '18:00');
  eq(status(s.staff.id, '09:00').status, 'done', 'утренняя смена отработана');
  const ev = status(s.staff.id, '17:00');
  eq([ev.status, ev.lateMin], ['late', 0], 'вечерняя смена в 18:00 без прихода — «опаздывает», а не «отработал»');
  NOW = ms('2026-11-13', '22:00');
  eq(status(s.staff.id, '17:00').status, 'absent', 'вечерняя смена без прихода — «не вышел»');
  f.must('saveEntry', { token: f.admin, entry: { staffId: s.staff.id, date: '2026-11-13', inTime: '17:20' } });
  const ev2 = status(s.staff.id, '17:00');
  eq([ev2.status, ev2.lateMin, status(s.staff.id, '09:00').lateMin], ['working', 20, 0], 'вечерний приход в 17:20 — опоздание считается от вечерней смены');
}

// Ограничение попыток: чужой логин не закрывает вход админу; сброс блокировок
{
  NOW = ms('2026-11-13', '10:00');
  const f = fresh();
  let code = '';
  for (let i = 0; i < 12; i++) code = f.call('adminLogin', { login: 'hacker', password: 'x' }).code;
  eq(code, 'throttle', 'чужой логин: после 10 ошибок — пауза');
  ok(f.call('adminLogin', { login: 'admin', password: 'secret123' }).ok, 'попытки с чужим логином не закрывают вход настоящему админу');
  for (let i = 0; i < 12; i++) code = f.call('adminLogin', { login: 'admin', password: 'bad' }).code;
  eq(code, 'throttle', 'неверный пароль к логину админа — пауза');
  eq(f.call('adminLogin', { login: 'admin', password: 'secret123' }).code, 'throttle', 'во время паузы не проходит и верный пароль');
  for (let i = 0; i < 12; i++) code = f.call('login', { pin: '000001' }).code;
  eq(code, 'throttle', 'коды сотрудников: общая пауза');
  ok(!f.call('resetLoginLocks', {}).ok, 'снять блокировку без входа админа нельзя');
  eq(f.must('resetLoginLocks', { token: f.admin }), { ok: true }, 'блокировки сняты');
  eq(['fails_w', 'fails_a', 'fails_ax'].map((k) => f.store.getPrivate(k)), ['[]', '[]', '[]'], 'все три счётчика очищены');
  ok(f.call('adminLogin', { login: 'admin', password: 'secret123' }).ok, 'после сброса админ входит');
  eq(f.call('login', { pin: '000001' }).code, 'pin', 'после сброса код сотрудника снова проверяется');
}

// Кабинет сотрудника: без заметки и телефона, ставка — только когда деньги видны
{
  NOW = ms('2026-11-13', '10:00');
  const f = fresh();
  const s = f.must('saveStaff', { token: f.admin, staff: { name: 'Тест', phone: '+996 555 000 000', note: 'на испытательном, не продлевать', payType: 'hour', rate: 100 } });
  const lw = f.must('login', { pin: s.pin });
  eq(Object.keys(lw.worker.staff).sort(), ['color', 'id', 'name', 'payType', 'pinVersion', 'position', 'rate', 'startDate'], 'деньги видны: поля сотрудника + ставка');
  eq(lw.worker.staff.rate, 100, 'ставка в кабинете, когда деньги видны');
  f.must('saveSettings', { token: f.admin, settings: { workerSeesMoney: '0' } });
  const me = f.must('me', { token: lw.token });
  eq(Object.keys(me.staff).sort(), ['color', 'id', 'name', 'payType', 'pinVersion', 'position', 'startDate'], 'деньги скрыты: ставки нет');
  const ci = f.must('clockIn', { token: lw.token });
  ok(!JSON.stringify([me, ci]).includes('испытательном') && !JSON.stringify([me, ci]).includes('+996 555 000 000'),'заметка и телефон не уходят в кабинет');
}

// Выгрузка всех данных и проверки для облачного сервера (exportAll, verifyAdminToken, checkAdminPassword)
{
  NOW = ms('2026-11-13', '10:00');
  const s = Core.memoryStore({});
  const k = Core.createCore(s, { now: () => NOW, randomBytes: (n) => Array.from(randomBytes(n)) });
  k.setAdminPassword('secret123');
  const cl = (action, payload = {}) => k.handle(Object.assign({ action }, payload));
  const mu = (action, payload) => { const r = cl(action, payload); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  const adm = mu('adminLogin', { login: 'admin', password: 'secret123' }).token;
  mu('saveSettings', { token: adm, settings: { businessName: 'Кофейня «Тест»' } });
  const st = mu('saveStaff', { token: adm, staff: { name: 'Аня', payType: 'hour', rate: 150, phone: '+996 700 000 001' } });
  mu('saveShift', { token: adm, shift: { staffId: st.staff.id, date: '2026-11-13', start: '09:00', end: '18:00', breakMin: 60 } });
  mu('saveAdjustment', { token: adm, adjustment: { staffId: st.staff.id, type: 'bonus', amount: 500, date: '2026-11-13' } });
  const w = mu('login', { pin: st.pin });
  mu('clockIn', { token: w.token });

  const before = JSON.stringify(s.data);
  const ex = mu('exportAll', { token: adm });
  eq(JSON.stringify(s.data), before, 'exportAll ничего не меняет в хранилище');
  eq(Object.keys(ex).sort(), ['adjustments', 'businessName', 'entries', 'exportedAt', 'settings', 'shifts', 'staff'], 'exportAll: все разделы на месте');
  eq(ex.businessName, 'Кофейня «Тест»', 'exportAll: название бизнеса');
  eq([ex.staff.length, ex.shifts.length, ex.entries.length, ex.adjustments.length], [1, 1, 1, 1], 'exportAll: строки всех таблиц');
  ok(!JSON.stringify(ex).includes('pinHash') && ex.staff[0].phone === '+996 700 000 001', 'exportAll: без хеша кода, остальные поля сотрудника есть');
  ok(/^2026-11-13T10:00:00\+06:00$/.test(ex.exportedAt), 'exportAll: время выгрузки по местному времени', ex.exportedAt);
  eq(ex.settings.tzOffset, '360', 'exportAll: настройки целиком');
  eq(cl('exportAll', { token: w.token }).code, 'auth', 'exportAll: работнику нельзя');
  eq(cl('exportAll', {}).code, 'auth', 'exportAll: без входа нельзя');

  ok(k.verifyAdminToken(adm) === true, 'verifyAdminToken: свой токен');
  ok(k.verifyAdminToken(w.token) === false, 'verifyAdminToken: токен работника не подходит');
  ok(k.verifyAdminToken(adm.slice(0, -2) + 'xx') === false, 'verifyAdminToken: подделка');
  ok(k.verifyAdminToken('') === false && k.verifyAdminToken(undefined) === false, 'verifyAdminToken: пусто');
  ok(k.checkAdminPassword('secret123') === true && k.checkAdminPassword('secret12') === false && k.checkAdminPassword() === false, 'checkAdminPassword');
  ok(k.passwordHash('ABCD', 'salt') === k.passwordHash('ABCD', 'salt') && k.passwordHash('ABCD', 'salt') !== k.passwordHash('ABCD', 'salt2'), 'passwordHash: с солью, повторяемый');
  k.setAdminPassword('newsecret1');
  ok(k.verifyAdminToken(adm) === false, 'verifyAdminToken: после смены пароля старый токен не действует');
  NOW = ms('2026-12-31', '10:00');
  const adm2 = mu('adminLogin', { login: 'admin', password: 'newsecret1' }).token;
  NOW = ms('2027-01-20', '10:00');
  ok(k.verifyAdminToken(adm2) === false, 'verifyAdminToken: просроченный токен');
}

/* ---------------- saveEntries: пакет отметок одним запросом, всё или ничего (specs/003, C-CORE-3) ---------------- */
eq([U.dayLabel('2026-11-18'), U.dayLabel('2026-01-01'), U.dayLabel('2026-05-09'), U.dayLabel('2026-12-31')], ['18 ноября', '1 января', '9 мая', '31 декабря'], 'dayLabel: день и месяц в родительном падеже');
{
  NOW = ms('2026-11-17', '12:00'); // вторник, полдень
  const f = fresh();
  const T = f.admin;
  const sw = f.must('saveStaff', { token: T, staff: { name: 'Айгуль', payType: 'shift', rate: 1500, startDate: '2026-11-01' } });
  const hw = f.must('saveStaff', { token: T, staff: { name: 'Бекзат', payType: 'hour', rate: 200, startDate: '2026-09-01' } });
  const id = sw.staff.id, hid = hw.staff.id;
  const entries = () => f.store.data.tables.entries;
  const snap = () => JSON.stringify(f.store.data.tables.entries);
  // Сколько раз ядро писало отметки и брало блокировку
  const log = [];
  const origMany = f.store.insertMany, origOne = f.store.insert, origLock = f.store.lock;
  f.store.insertMany = (t, rows) => { log.push('insertMany:' + t + ':' + rows.length); return origMany(t, rows); };
  f.store.insert = (t, row) => { log.push('insert:' + t); return origOne(t, row); };
  f.store.lock = (fn) => { log.push('lock'); return origLock(fn); };
  const row = (staffId) => f.must('payroll', { token: T, from: NOV[0], to: NOV[1] }).rows.find((r) => r.staffId === staffId);
  const batch = (list) => f.call('saveEntries', { token: T, entries: list });

  // Одна смена уже отмечена обычным способом
  const single = f.must('saveEntry', { token: T, entry: { staffId: id, date: '2026-11-03', inTime: '09:00', outTime: '18:00' } }).entry;
  const before = row(id);
  eq([before.shifts, before.base], [1, 1500], 'до пакета: 1 смена, 1500');

  // Пакет из трёх дней
  log.length = 0;
  const res = f.must('saveEntries', { token: T, entries: [
    { staffId: id, date: '2026-11-04', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-05', inTime: '09:00', outTime: '18:00', note: '  забыла отметиться  ' },
    { staffId: id, date: '2026-11-06', inTime: '10:00', outTime: '19:00' }
  ] });
  eq(log, ['lock', 'insertMany:entries:3'], 'пакет: под блокировкой, одна запись insertMany на все строки');
  eq(res.entries.length, 3, 'пакет: в ответе три отметки');
  eq(Object.keys(res.entries[0]), Object.keys(single), 'пакет: поля строки — как у новой отметки из saveEntry');
  ok(res.entries.every((e) => e.source === 'admin' && e.edited === '1' && e.inGeo === '' && e.outGeo === '' && e.staffId === id && e.staffName === 'Айгуль'), 'пакет: source admin, edited 1, без гео, имя сотрудника', res.entries);
  eq([res.entries[0].inAt, res.entries[0].outAt, res.entries[2].inAt], [at('2026-11-04', '09:00'), at('2026-11-04', '18:00'), at('2026-11-06', '10:00')], 'пакет: время по поясу компании');
  eq([res.entries[0].note, res.entries[1].note], ['', 'забыла отметиться'], 'пакет: заметка без пробелов по краям');
  ok(new Set(res.entries.map((e) => e.id)).size === 3 && res.entries.every((e) => e.id && e.id !== single.id), 'пакет: у каждой отметки свой id');
  eq(JSON.stringify(entries().slice(-3)), JSON.stringify(res.entries), 'пакет: в хранилище ровно то, что в ответе');
  const after = row(id);
  eq([after.shifts - before.shifts, after.base - before.base], [3, 4500], 'ведомость после пакета: +3 смены и +4500 у посменной оплаты');
  eq(after.days.filter((d) => ['2026-11-04', '2026-11-05', '2026-11-06'].includes(d.date)).map((d) => [d.worked, d.hours]), [[true, 9], [true, 9], [true, 9]], 'дни пакета отработаны: по 9 ч (графика нет — перерыв не вычитается)');

  // Всё или ничего: ошибка в третьем элементе — не сохраняется ни один
  let s0 = snap();
  log.length = 0;
  let r = batch([
    { staffId: id, date: '2026-11-07', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-08', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-09', inTime: '09:00' }
  ]);
  eq([r.ok, r.error, r.code], [false, '9 ноября: укажите время ухода', 'bad'], 'ошибка в 3-м элементе: текст с днём');
  eq(snap(), s0, 'ошибка в 3-м элементе: ни одной новой отметки');
  ok(!log.some((x) => x.startsWith('insert')), 'ошибка в 3-м элементе: записи не было', log);
  eq(row(id).shifts, after.shifts, 'ошибка в пакете: ведомость прежняя');
  r = batch([
    { staffId: id, date: '2026-11-07', inTime: '09:00', outTime: '18:00' },
    { staffId: 'nope', date: '2026-11-08', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-30', inTime: '09:00', outTime: '18:00' }
  ]);
  eq(r.error, '8 ноября: сотрудник не найден', 'неизвестный сотрудник: ошибка с днём, первая ошибка по порядку');
  eq(snap(), s0, 'неизвестный сотрудник: ничего не записано');

  // Проверки полей — как у saveEntry
  eq(batch([{ staffId: id, date: '07.11.2026', inTime: '09:00', outTime: '18:00' }]).error, 'Неверная дата', 'неверная дата');
  eq(batch([{ staffId: id, date: '2026-11-07', outTime: '18:00' }]).error, '7 ноября: укажите время прихода', 'без прихода');
  eq(batch([{ staffId: id, date: '2026-11-07', inTime: '09:00', outTime: '25:00' }]).error, '7 ноября: время ухода — в формате ЧЧ:ММ', 'уход не ЧЧ:ММ');
  eq(batch([{ staffId: id, date: '2026-11-07', inTime: '9:00', outTime: '18:00' }]).error, '7 ноября: укажите время прихода', 'приход не ЧЧ:ММ');
  eq(batch([null]).error, 'Неверная дата', 'пустой элемент — ошибка, а не сбой сервера');
  eq(snap(), s0, 'после ошибок полей ничего не записано');

  // Количество: 1–62
  eq(batch([]).error, 'Нет смен для сохранения', '0 элементов — ошибка');
  eq(f.call('saveEntries', { token: T }).error, 'Нет смен для сохранения', 'без поля entries — ошибка');
  eq(f.call('saveEntries', { token: T, entries: { 0: {} } }).error, 'Нет смен для сохранения', 'не массив — ошибка');
  const days62 = U.eachDay(U.addDays('2026-11-16', -61), '2026-11-16');
  eq(days62.length, 62, '62 дня подряд');
  const big = days62.map((d) => ({ staffId: hid, date: d, inTime: '10:00', outTime: '14:00' }));
  r = batch(big.concat([{ staffId: hid, date: '2026-11-17', inTime: '08:00', outTime: '09:00' }]));
  eq([r.ok, r.error], [false, 'За один раз — не больше 62 смен'], '63 элемента — ошибка');
  eq(snap(), s0, '63 элемента — ничего не записано');
  log.length = 0;
  r = batch(big);
  ok(r.ok && r.data.entries.length === 62, '62 элемента — сохранены', r.error);
  eq(log, ['lock', 'insertMany:entries:62'], '62 отметки — одной записью');
  const p62 = f.must('payroll', { token: T, from: days62[0], to: days62[61] }).rows.find((x) => x.staffId === hid);
  eq([p62.shifts, p62.hours, p62.base], [62, 248, 49600], '62 смены по 4 ч у почасовой оплаты');

  // Пересечения с сохранённой закрытой отметкой (3 ноября 09:00–18:00)
  s0 = snap();
  eq(batch([{ staffId: id, date: '2026-11-03', inTime: '17:00', outTime: '20:00' }]).error, '3 ноября: время пересекается с другой отметкой', 'пересечение с сохранённой закрытой отметкой');
  eq(batch([{ staffId: id, date: '2026-11-03', inTime: '10:00', outTime: '12:00' }]).error, '3 ноября: время пересекается с другой отметкой', 'отметка внутри сохранённой — пересечение');
  eq(batch([{ staffId: id, date: '2026-11-02', inTime: '20:00', outTime: '10:00' }]).error, '2 ноября: время пересекается с другой отметкой', 'ночная смена накрывает утро следующего дня');
  eq(snap(), s0, 'при пересечениях ничего не записано');
  r = batch([{ staffId: id, date: '2026-11-03', inTime: '18:00', outTime: '21:00' }, { staffId: id, date: '2026-11-03', inTime: '06:00', outTime: '09:00' }]);
  ok(r.ok, 'стык (ушёл в 18:00 — пришёл в 18:00) — не пересечение', r.error);
  // Та же смена у другого сотрудника — можно
  const other = f.must('saveStaff', { token: T, staff: { name: 'Другой', payType: 'hour', rate: 100 } });
  ok(batch([{ staffId: other.staff.id, date: '2026-11-03', inTime: '09:00', outTime: '18:00' }]).ok, 'то же время у другого сотрудника — можно');

  // Пересечения с незакрытой отметкой: конец = max(сейчас, приход + 1 мин)
  f.must('saveEntry', { token: T, entry: { staffId: id, date: '2026-11-17', inTime: '08:00' } });
  s0 = snap();
  eq(batch([{ staffId: id, date: '2026-11-17', inTime: '11:00', outTime: '11:30' }]).error, '17 ноября: время пересекается с другой отметкой', 'незакрытая с 08:00 занимает время до «сейчас»');
  eq(batch([{ staffId: id, date: '2026-11-17', inTime: '07:00', outTime: '08:01' }]).error, '17 ноября: время пересекается с другой отметкой', 'смена, заходящая на приход незакрытой, — пересечение');
  eq(snap(), s0, 'пересечение с незакрытой — ничего не записано');
  ok(batch([{ staffId: id, date: '2026-11-17', inTime: '06:00', outTime: '08:00' }]).ok, 'смена до прихода незакрытой — можно');
  const lw = f.must('saveStaff', { token: T, staff: { name: 'Ранний', payType: 'hour', rate: 100 } });
  f.must('saveEntry', { token: T, entry: { staffId: lw.staff.id, date: '2026-11-17', inTime: '12:03' } }); // приход через 3 мин (допуск 5 мин)
  eq(batch([{ staffId: lw.staff.id, date: '2026-11-17', inTime: '12:03', outTime: '12:04' }]).error, '17 ноября: время пересекается с другой отметкой', 'незакрытая с приходом позже «сейчас» занимает хотя бы минуту');

  // Пересечения внутри пакета, в том числе ночная смена через полночь
  s0 = snap();
  eq(batch([
    { staffId: id, date: '2026-11-10', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-10', inTime: '17:00', outTime: '22:00' }
  ]).error, '10 ноября: время пересекается с другой отметкой', 'два пересекающихся элемента пакета — ошибка');
  eq(batch([
    { staffId: id, date: '2026-11-11', inTime: '22:00', outTime: '06:00' },
    { staffId: id, date: '2026-11-12', inTime: '05:00', outTime: '10:00' }
  ]).error, '12 ноября: время пересекается с другой отметкой', 'ночная смена из пакета пересекается с утром следующего дня');
  eq(batch([
    { staffId: id, date: '2026-11-10', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-10', inTime: '09:00', outTime: '18:00' }
  ]).error, '10 ноября: время пересекается с другой отметкой', 'один и тот же день дважды — ошибка');
  eq(snap(), s0, 'пересечения внутри пакета — ничего не записано');
  r = batch([
    { staffId: id, date: '2026-11-11', inTime: '22:00', outTime: '06:00' },
    { staffId: id, date: '2026-11-12', inTime: '06:00', outTime: '10:00' },
    { staffId: hid, date: '2026-11-11', inTime: '22:00', outTime: '06:00' }
  ]);
  ok(r.ok, 'ночная смена и утро после неё без пересечения; то же время у другого сотрудника', r.error);
  const night = r.ok ? r.data.entries[0] : {};
  eq([night.date, night.inAt, night.outAt], ['2026-11-11', at('2026-11-11', '22:00'), at('2026-11-12', '06:00')], 'ночная смена: уход на следующие сутки, дата — день прихода');
  eq(row(id).days.find((d) => d.date === '2026-11-11').hours, 8, 'ночная смена 22:00–06:00 — 8 ч');

  // Будущее: приход и уход не позже «сейчас + 5 мин»
  s0 = snap();
  eq(batch([{ staffId: id, date: '2026-11-18', inTime: '09:00', outTime: '18:00' }]).error, '18 ноября: приход не может быть в будущем', 'будущий день — ошибка');
  eq(batch([{ staffId: id, date: '2026-11-17', inTime: '12:30', outTime: '13:00' }]).error, '17 ноября: приход не может быть в будущем', 'приход позже «сейчас» — ошибка');
  eq(batch([{ staffId: id, date: '2026-11-15', inTime: '09:00', outTime: '18:00' }, { staffId: id, date: '2026-11-17', inTime: '09:00', outTime: '13:00' }]).error, '17 ноября: уход не может быть в будущем', 'уход позже «сейчас» — ошибка, первый день тоже не сохранён');
  eq(batch([{ staffId: id, date: '2026-11-16', inTime: '22:00', outTime: '14:00' }]).error, '16 ноября: уход не может быть в будущем', 'ночная смена с уходом завтра днём — в будущем');
  eq(snap(), s0, 'будущее — ничего не записано');
  const lw2 = f.must('saveStaff', { token: T, staff: { name: 'Граница', payType: 'hour', rate: 100 } });
  ok(batch([{ staffId: lw2.staff.id, date: '2026-11-17', inTime: '09:00', outTime: '12:05' }]).ok, 'уход ровно «сейчас + 5 мин» — можно');

  // Доступ: только администратор
  const wtok = f.must('login', { pin: sw.pin }).token;
  s0 = snap();
  const asWorker = f.call('saveEntries', { token: wtok, entries: [{ staffId: id, date: '2026-11-14', inTime: '09:00', outTime: '18:00' }] });
  eq([asWorker.ok, asWorker.code], [false, 'auth'], 'токен сотрудника — отказ');
  eq(f.call('saveEntries', { entries: [{ staffId: id, date: '2026-11-14', inTime: '09:00', outTime: '18:00' }] }).code, 'auth', 'без входа — отказ');
  eq(snap(), s0, 'без прав ничего не записано');
  eq(f.call('saveEntries', { token: wtok, entries: [] }).code, 'auth', 'права проверяются раньше содержимого');

  // saveEntry не изменился: незакрытая отметка и уход в будущем по-прежнему разрешены
  ok(f.call('saveEntry', { token: T, entry: { staffId: lw2.staff.id, date: '2026-11-17', inTime: '12:00' } }).ok, 'saveEntry: отметка без ухода — как раньше');
  f.store.insertMany = origMany; f.store.insert = origOne; f.store.lock = origLock;
}

/* ---------------- saveEntries: забытая незакрытая отметка не закрывает пакет за последующие дни ---------------- */
{
  NOW = ms('2026-11-17', '12:00');
  const f = fresh();
  const T = f.admin;
  const id = f.must('saveStaff', { token: T, staff: { name: 'Нурлан', payType: 'shift', rate: 1000, startDate: '2026-11-01' } }).staff.id;
  // 10 ноября пришёл и забыл уйти — отметка висит незакрытой неделю
  f.must('saveEntry', { token: T, entry: { staffId: id, date: '2026-11-10', inTime: '09:00' } });
  const r1 = f.call('saveEntries', { token: T, entries: [
    { staffId: id, date: '2026-11-12', inTime: '09:00', outTime: '18:00' },
    { staffId: id, date: '2026-11-14', inTime: '09:00', outTime: '18:00' }
  ] });
  ok(r1.ok, 'пакет за дни после забытой незакрытой отметки сохраняется', r1.error);
  eq(f.call('saveEntries', { token: T, entries: [{ staffId: id, date: '2026-11-10', inTime: '09:00', outTime: '10:00' }] }).error,
    '10 ноября: время пересекается с другой отметкой', 'минута прихода забытой отметки по-прежнему занята');
  // Сегодня пришёл в 10:00 и сейчас на смене — время до «сейчас» занято
  f.must('saveEntry', { token: T, entry: { staffId: id, date: '2026-11-17', inTime: '10:00' } });
  eq(f.call('saveEntries', { token: T, entries: [{ staffId: id, date: '2026-11-17', inTime: '10:30', outTime: '11:30' }] }).error,
    '17 ноября: время пересекается с другой отметкой', 'идущая сейчас смена занимает время до «сейчас»');
}

/* ---------------- saveEntries: дата должна существовать (доработка после ревью 20.11) ---------------- */
{
  NOW = ms('2026-11-17', '12:00');
  const f = fresh();
  const T = f.admin;
  const id = f.must('saveStaff', { token: T, staff: { name: 'Календарь', payType: 'hour', rate: 100, startDate: '2024-01-01' } }).staff.id;
  const snap = () => JSON.stringify(f.store.data.tables.entries);
  const batch = (list) => f.call('saveEntries', { token: T, entries: list });
  const s0 = snap();
  eq(batch([{ staffId: id, date: '2026-02-30', inTime: '09:00', outTime: '18:00' }]).error, 'Неверная дата', 'saveEntries: 30 февраля — «Неверная дата»');
  eq(batch([{ staffId: id, date: '2026-04-31', inTime: '09:00', outTime: '18:00' }]).error, 'Неверная дата', 'saveEntries: 31 апреля — «Неверная дата»');
  eq(batch([{ staffId: id, date: '2026-02-29', inTime: '09:00', outTime: '18:00' }]).error, 'Неверная дата', 'saveEntries: 29 февраля невисокосного года — «Неверная дата»');
  eq(batch([{ staffId: id, date: '2026-11-03', inTime: '09:00', outTime: '18:00' }, { staffId: id, date: '2026-02-30', inTime: '09:00', outTime: '18:00' }]).error, 'Неверная дата', 'saveEntries: несуществующая дата во 2-м элементе — ошибка');
  eq(snap(), s0, 'saveEntries: при несуществующей дате ничего не записано');
  const leap = batch([{ staffId: id, date: '2024-02-29', inTime: '09:00', outTime: '18:00' }]);
  ok(leap.ok && leap.data.entries[0].date === '2024-02-29', 'saveEntries: 29 февраля високосного года — можно', leap.error);
  eq(batch([{ staffId: id, date: '2026-11-30', inTime: '09:00', outTime: '18:00' }]).error, '30 ноября: приход не может быть в будущем', 'saveEntries: существующая дата проходит дальше, к проверке будущего');
}

/* ---------------- adminClockIn: приход за сотрудника с «Главной» (C-CORE-4) ---------------- */
{
  NOW = ms('2026-11-17', '12:00'); // вторник, полдень
  const f = fresh();
  const T = f.admin;
  const add = (name) => f.must('saveStaff', { token: T, staff: { name, payType: 'hour', rate: 200, startDate: '2026-11-01' } });
  const entries = () => f.store.data.tables.entries;
  const snap = () => JSON.stringify(entries());
  const clockIn = (staffId, time, extra = {}) => f.call('adminClockIn', Object.assign({ token: T, staffId, time }, extra));
  const log = [];
  const origOne = f.store.insert, origMany = f.store.insertMany, origLock = f.store.lock;
  f.store.insert = (t, row) => { log.push('insert:' + t); return origOne(t, row); };
  f.store.insertMany = (t, rows) => { log.push('insertMany:' + t); return origMany(t, rows); };
  f.store.lock = (fn) => { log.push('lock'); return origLock(fn); };

  // Обычный приход: сегодня, по поясу компании, поля — как у новой отметки
  const sa = add('Асель');
  log.length = 0;
  let r = clockIn(sa.staff.id, '09:30', { note: '  забыла отметиться  ' });
  ok(r.ok, 'adminClockIn: обычный приход сохранён', r.error);
  const e1 = r.ok ? r.data.entry : {};
  eq(log, ['lock', 'insert:entries'], 'adminClockIn: под блокировкой, одна запись');
  eq(Object.keys(e1), Core.SCHEMA.entries.cols, 'adminClockIn: поля строки — колонки «Табеля»');
  eq([e1.staffId, e1.staffName, e1.date, e1.inAt, e1.outAt, e1.source, e1.inGeo, e1.outGeo, e1.note, e1.edited],
    [sa.staff.id, 'Асель', '2026-11-17', at('2026-11-17', '09:30'), '', 'admin', '', '', 'забыла отметиться', '1'], 'adminClockIn: дата сегодня, время по поясу, source admin, edited 1, заметка без пробелов');
  ok(e1.id && entries().length === 1 && JSON.stringify(entries()[0]) === JSON.stringify(e1), 'adminClockIn: в хранилище ровно то, что в ответе');
  ok(f.must('dashboard', { token: T }).onShift.some((x) => x.entry.id === e1.id), 'adminClockIn: сотрудник на «Главной» в «На смене»');
  const wtok = f.must('login', { pin: sa.pin }).token;
  const meOpen = f.must('me', { token: wtok }).open;
  eq(meOpen && meOpen.id, e1.id, 'adminClockIn: сотрудник видит идущую смену у себя');
  // Уже идёт смена — как у clockIn
  let s0 = snap();
  eq(clockIn(sa.staff.id, '11:00').error, 'Смена уже идёт — с 09:30', 'adminClockIn: смена уже идёт — ошибка с временем прихода');
  eq(snap(), s0, 'adminClockIn: при идущей смене ничего не записано');
  ok(!f.call('clockIn', { token: wtok }).ok, 'после adminClockIn сотрудник сам второй приход не отметит');

  // Время чуть впереди (до 5 мин) — сегодня; дальше — вчерашний вечер
  const sb = add('Бакыт'), sc = add('Чолпон'), sd = add('Данияр');
  r = clockIn(sb.staff.id, '12:04');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-17', at('2026-11-17', '12:04')], 'adminClockIn: на 4 мин впереди «сейчас» — сегодня');
  r = clockIn(sc.staff.id, '12:05');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-17', at('2026-11-17', '12:05')], 'adminClockIn: ровно «сейчас + 5 мин» — ещё сегодня');
  r = clockIn(sd.staff.id, '12:06');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-16', at('2026-11-16', '12:06')], 'adminClockIn: на 6 мин впереди — это уже вчера');
  NOW = ms('2026-11-18', '00:30');
  const se = add('Эрмек');
  r = clockIn(se.staff.id, '23:00');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-17', at('2026-11-17', '23:00')], 'adminClockIn: в 00:30 время 23:00 — вчерашний вечер, дата вчера');

  // Ночная смена после полуночи получает дату смены — как приход с телефона
  NOW = ms('2026-11-17', '12:00');
  const sn = add('Ночной'), sw2 = add('Ночной-телефон');
  [sn, sw2].forEach((s) => f.must('saveShift', { token: T, shift: { staffId: s.staff.id, date: '2026-11-17', start: '22:00', end: '06:00', breakMin: 0 } }));
  NOW = ms('2026-11-18', '01:30');
  r = clockIn(sn.staff.id, '01:00');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-17', at('2026-11-18', '01:00')], 'adminClockIn: ночная смена, приход в 01:00 — дата смены (вчера)');
  NOW = ms('2026-11-18', '01:00');
  const phone = f.must('clockIn', { token: f.must('login', { pin: sw2.pin }).token });
  eq(phone.open.date, r.ok && r.data.entry.date, 'adminClockIn: дата та же, что у прихода с телефона в то же время');
  // Ранний приход перед сменой с 00:00 — дата смены (завтра)
  NOW = ms('2026-11-17', '12:00');
  const sm = add('Полночь');
  f.must('saveShift', { token: T, shift: { staffId: sm.staff.id, date: '2026-11-19', start: '00:00', end: '08:00', breakMin: 0 } });
  NOW = ms('2026-11-18', '23:50');
  r = clockIn(sm.staff.id, '23:40');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt], ['2026-11-19', at('2026-11-18', '23:40')], 'adminClockIn: приход за 20 мин до смены с 00:00 — дата смены');

  // Пересечение с закрытой отметкой
  NOW = ms('2026-11-17', '12:00');
  const sx = add('Пересечение');
  f.must('saveEntry', { token: T, entry: { staffId: sx.staff.id, date: '2026-11-17', inTime: '08:00', outTime: '10:00' } });
  s0 = snap();
  log.length = 0;
  eq(clockIn(sx.staff.id, '09:00').error, 'Время пересекается с другой отметкой', 'adminClockIn: приход внутри закрытой отметки — ошибка');
  eq(clockIn(sx.staff.id, '08:00').error, 'Время пересекается с другой отметкой', 'adminClockIn: приход в минуту начала закрытой отметки — ошибка');
  eq(clockIn(sx.staff.id, '07:00').error, 'Время пересекается с другой отметкой', 'adminClockIn: смена с 07:00 до «сейчас» накрыла бы закрытую 08:00–10:00 — ошибка');
  eq(snap(), s0, 'adminClockIn: при пересечении ничего не записано');
  ok(!log.some((x) => x.startsWith('insert')), 'adminClockIn: при ошибке записи не было', log);
  r = clockIn(sx.staff.id, '10:00');
  ok(r.ok && r.data.entry.inAt === at('2026-11-17', '10:00'), 'adminClockIn: приход ровно в минуту ухода — стык, можно', r.error);
  // Забытая незакрытая отметка (зависла) — не мешает, как и у clockIn
  const sf = add('Забыл');
  f.must('saveEntry', { token: T, entry: { staffId: sf.staff.id, date: '2026-11-10', inTime: '09:00' } });
  ok(clockIn(sf.staff.id, '11:00').ok, 'adminClockIn: зависшая отметка недельной давности не мешает новому приходу');

  // Проверки входа
  const sg = add('Архив');
  f.must('archiveStaff', { token: T, id: sg.staff.id, active: false });
  const sh2 = add('Формат');
  s0 = snap();
  eq(clockIn(sg.staff.id, '09:00').error, 'Сотрудник в архиве', 'adminClockIn: архивный — ошибка');
  eq(clockIn('nope', '09:00').error, 'Сотрудник не найден', 'adminClockIn: неизвестный сотрудник — ошибка');
  eq(clockIn(sh2.staff.id, '9:00').error, 'Время прихода — в формате ЧЧ:ММ', 'adminClockIn: время не ЧЧ:ММ — ошибка');
  eq(clockIn(sh2.staff.id, '24:00').error, 'Время прихода — в формате ЧЧ:ММ', 'adminClockIn: 24:00 — ошибка');
  eq(clockIn(sh2.staff.id, '').error, 'Укажите время прихода', 'adminClockIn: без времени — ошибка');
  eq(f.call('adminClockIn', { token: T, staffId: sh2.staff.id }).error, 'Укажите время прихода', 'adminClockIn: поле time не передано — ошибка');
  // Не-админ — отказ раньше любых проверок
  const wt = f.must('login', { pin: sh2.pin }).token;
  eq(f.call('adminClockIn', { token: wt, staffId: sh2.staff.id, time: '09:00' }).code, 'auth', 'adminClockIn: токен сотрудника — отказ');
  eq(f.call('adminClockIn', { staffId: sh2.staff.id, time: '09:00' }).code, 'auth', 'adminClockIn: без входа — отказ');
  eq(f.call('adminClockIn', { token: wt, staffId: 'nope' }).code, 'auth', 'adminClockIn: права проверяются раньше содержимого');
  eq(snap(), s0, 'adminClockIn: после всех отказов ничего не записано');
  r = clockIn(sh2.staff.id, '08:00', { note: 'я'.repeat(300) });
  ok(r.ok && r.data.entry.note.length === 200, 'adminClockIn: заметка обрезается до 200 символов');
  f.store.insert = origOne; f.store.insertMany = origMany; f.store.lock = origLock;
}

/* ---------------- closeEntry: закрыть смену за сотрудника (C-CORE-5) ---------------- */
{
  NOW = ms('2026-11-16', '12:00');
  const f = fresh();
  const T = f.admin;
  const add = (name) => f.must('saveStaff', { token: T, staff: { name, payType: 'hour', rate: 200, startDate: '2026-11-01' } });
  const entries = () => f.store.data.tables.entries;
  const snap = () => JSON.stringify(entries());
  const byId = (id) => entries().find((e) => e.id === id);
  const close = (id, time, extra = {}) => f.call('closeEntry', Object.assign({ token: T, id, time }, extra));
  const log = [];
  const origUpd = f.store.update, origLock = f.store.lock;
  f.store.update = (t, id, row) => { log.push('update:' + t); return origUpd(t, id, row); };
  f.store.lock = (fn) => { log.push('lock'); return origLock(fn); };

  // Ночная смена: пришёл с телефона после полуночи, дата отметки — вчера (дата смены)
  const sn = add('Ночной');
  f.must('saveShift', { token: T, shift: { staffId: sn.staff.id, date: '2026-11-16', start: '22:00', end: '06:00', breakMin: 0 } });
  const wn = f.must('login', { pin: sn.pin }).token;
  NOW = ms('2026-11-17', '00:40');
  const open = f.must('clockIn', { token: wn, geo: { lat: 42.87, lng: 74.59, acc: 10 } }).open;
  eq([open.date, open.inAt], ['2026-11-16', at('2026-11-17', '00:40')], 'closeEntry: исходная ночная отметка — дата смены вчера, приход после полуночи');
  NOW = ms('2026-11-17', '07:00');
  log.length = 0;
  let r = close(open.id, '06:10');
  ok(r.ok, 'closeEntry: ночная отметка закрыта', r.error);
  const c1 = r.ok ? r.data.entry : {};
  eq(log, ['lock', 'update:entries'], 'closeEntry: под блокировкой, одна запись');
  eq([c1.date, c1.inAt, c1.outAt, c1.edited], ['2026-11-16', open.inAt, at('2026-11-17', '06:10'), '1'], 'closeEntry: дата и приход не тронуты, уход — на дату ПРИХОДА');
  eq([c1.id, c1.source, c1.inGeo, c1.outGeo, c1.note, c1.staffName], [open.id, 'worker', open.inGeo, '', '', 'Ночной'], 'closeEntry: остальные поля прежние (source, гео прихода, заметка)');
  eq(JSON.stringify(byId(open.id)), JSON.stringify(c1), 'closeEntry: в хранилище ровно то, что в ответе');
  eq(f.must('me', { token: wn }).open, null, 'closeEntry: у сотрудника смена больше не идёт');
  const day16 = f.must('payroll', { token: T, from: NOV[0], to: NOV[1] }).rows.find((x) => x.staffId === sn.staff.id).days.find((d) => d.date === '2026-11-16');
  eq([day16.hours, day16.lateMin], [5.5, 160], 'closeEntry: в ведомости 5,5 ч в дне смены, опоздание сохранилось');
  // Уже закрыта
  let s0 = snap();
  eq(close(open.id, '06:30').error, 'Смена уже закрыта', 'closeEntry: повторное закрытие — ошибка');
  eq(snap(), s0, 'closeEntry: повторное закрытие ничего не меняет');

  // Уход не позже прихода — на следующие сутки
  NOW = ms('2026-11-16', '20:00');
  const sb = add('Вечер');
  const eb = f.must('adminClockIn', { token: T, staffId: sb.staff.id, time: '20:00', note: 'опоздал' }).entry;
  NOW = ms('2026-11-17', '12:00');
  r = close(eb.id, '04:00');
  eq(r.ok && [r.data.entry.date, r.data.entry.inAt, r.data.entry.outAt], ['2026-11-16', at('2026-11-16', '20:00'), at('2026-11-17', '04:00')], 'closeEntry: уход 04:00 раньше прихода 20:00 — на следующие сутки');
  eq(r.ok && r.data.entry.note, 'опоздал', 'closeEntry: заметка не передана — прежняя');

  // Длиннее суток: уход берётся в пределах даты прихода, +24 ч даёт не больше суток ровно.
  // Ровно сутки (уход в минуту прихода) — можно; перебор всех ЧЧ:ММ — ни одной смены длиннее суток.
  const sd = add('Сутки');
  const ed = f.must('saveEntry', { token: T, entry: { staffId: sd.staff.id, date: '2026-11-15', inTime: '09:00' } }).entry;
  r = close(ed.id, '09:00');
  eq(r.ok && r.data.entry.outAt, at('2026-11-16', '09:00'), 'closeEntry: уход в минуту прихода — ровно сутки, можно');
  {
    const g = fresh();
    const gid = g.must('saveStaff', { token: g.admin, staff: { name: 'Перебор', payType: 'hour', rate: 100 } }).staff.id;
    const results = [];
    for (let m = 0; m < 1440; m += 7) {
      const time = U.pad(Math.floor(m / 60)) + ':' + U.pad(m % 60);
      const en0 = g.must('saveEntry', { token: g.admin, entry: { staffId: gid, date: '2026-11-10', inTime: '13:37' } }).entry;
      g.store.data.tables.entries.find((x) => x.id === en0.id).inAt = '2026-11-10T13:37:45+06:00'; // приход с секундами, как с телефона
      const res = g.call('closeEntry', { token: g.admin, id: en0.id, time });
      results.push(res.ok ? Date.parse(res.data.entry.outAt) - Date.parse('2026-11-10T13:37:45+06:00') : res.error);
    }
    ok(results.length > 200 && results.every((x) => typeof x === 'number' && x > 0 && x <= 24 * 3600000), 'closeEntry: при любом ЧЧ:ММ смена от 0 до 24 ч, «длиннее суток» не записывается', results.filter((x) => typeof x !== 'number' || x <= 0 || x > 24 * 3600000));
  }

  // Уход в будущем
  const sf = add('Будущее');
  const ef = f.must('adminClockIn', { token: T, staffId: sf.staff.id, time: '10:00' }).entry;
  s0 = snap();
  log.length = 0;
  eq(close(ef.id, '12:30').error, 'Уход не может быть в будущем — проверьте время', 'closeEntry: уход позже «сейчас + 5 мин» — ошибка');
  eq(close(ef.id, '09:00').error, 'Уход не может быть в будущем — проверьте время', 'closeEntry: уход 09:00 раньше прихода 10:00 — завтра, это будущее');
  eq(close(ef.id, '10:00').error, 'Уход не может быть в будущем — проверьте время', 'closeEntry: уход в минуту прихода — ровно сутки вперёд, будущее');
  eq(snap(), s0, 'closeEntry: при ошибке ничего не записано');
  ok(!log.some((x) => x.startsWith('update')), 'closeEntry: при ошибке записи не было', log);
  r = close(ef.id, '12:05', { note: '  ушёл раньше  ' });
  eq(r.ok && [r.data.entry.outAt, r.data.entry.note], [at('2026-11-17', '12:05'), 'ушёл раньше'], 'closeEntry: уход ровно «сейчас + 5 мин» — можно; переданная заметка заменяет прежнюю');

  // Заметка: передана пустая — очищается; null — как не передана
  const sg = add('Заметка');
  const eg = f.must('adminClockIn', { token: T, staffId: sg.staff.id, time: '08:00', note: 'была' }).entry;
  r = close(eg.id, '11:00', { note: '' });
  eq(r.ok && r.data.entry.note, '', 'closeEntry: передана пустая заметка — очищается');
  const eg2 = f.must('adminClockIn', { token: T, staffId: sg.staff.id, time: '11:30', note: 'вторая' }).entry;
  r = close(eg2.id, '11:45', { note: null });
  eq(r.ok && r.data.entry.note, 'вторая', 'closeEntry: note: null — заметка прежняя');

  // Нет отметки, неверное время, отказ без прав, испорченный приход
  const sh = add('Проверки');
  const eh = f.must('adminClockIn', { token: T, staffId: sh.staff.id, time: '09:00' }).entry;
  s0 = snap();
  eq(close('nope', '10:00').error, 'Отметка не найдена — обновите страницу', 'closeEntry: нет отметки — ошибка');
  eq(f.call('closeEntry', { token: T, time: '10:00' }).error, 'Отметка не найдена — обновите страницу', 'closeEntry: без id — ошибка');
  eq(close(eh.id, '').error, 'Укажите время ухода', 'closeEntry: без времени — ошибка');
  eq(close(eh.id, '7:00').error, 'Время ухода — в формате ЧЧ:ММ', 'closeEntry: время не ЧЧ:ММ — ошибка');
  const wh = f.must('login', { pin: sh.pin }).token;
  eq(f.call('closeEntry', { token: wh, id: eh.id, time: '10:00' }).code, 'auth', 'closeEntry: токен сотрудника — отказ');
  eq(f.call('closeEntry', { id: eh.id, time: '10:00' }).code, 'auth', 'closeEntry: без входа — отказ');
  eq(f.call('closeEntry', { token: wh, id: 'nope' }).code, 'auth', 'closeEntry: права проверяются раньше содержимого');
  eq(snap(), s0, 'closeEntry: после ошибок и отказов ничего не записано');
  byId(eh.id).inAt = '09:15'; // время прихода вписано руками в лист
  s0 = snap();
  eq(close(eh.id, '10:00').error, 'Время прихода не читается — исправьте отметку в табеле', 'closeEntry: испорченный приход — ошибка');
  eq(snap(), s0, 'closeEntry: испорченный приход — ничего не записано');
  // Смену сотрудника, ушедшего в архив, закрыть можно (висит после увольнения)
  const sa = add('Ушёл');
  const ea = f.must('adminClockIn', { token: T, staffId: sa.staff.id, time: '09:00' }).entry;
  f.must('archiveStaff', { token: T, id: sa.staff.id, active: false });
  ok(close(ea.id, '11:00').ok, 'closeEntry: смену сотрудника в архиве закрыть можно');
  f.store.update = origUpd; f.store.lock = origLock;
}

// Команды сотрудников
{
  const fs = Core.memoryStore({});
  const fc = Core.createCore(fs, { now: () => NOW, randomBytes: (n) => Array.from(randomBytes(n)) });
  const fcall = (action, payload = {}) => fc.handle(Object.assign({ action }, payload));
  const fmust = (action, payload) => { const r = fcall(action, payload); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  fc.setAdminPassword('secret123');
  const T = fmust('adminLogin', { login: 'admin', password: 'secret123' }).token;
  eq(fmust('adminInit', { token: T }).settings.teamsList, [], 'команды: по умолчанию нет');
  const s1 = fmust('saveStaff', { token: T, staff: { name: 'Аня' } }).staff;
  const s2 = fmust('saveStaff', { token: T, staff: { name: 'Боря' } }).staff;
  const s3 = fmust('saveStaff', { token: T, staff: { name: 'Вика' } }).staff;
  eq(s1.teamId, '', 'команды: новый сотрудник без команды');
  ok(!fcall('saveTeam', { team: { name: 'Кухня' } }).ok, 'команды: без токена нельзя');
  ok(!fcall('saveTeam', { token: T, team: { name: '  ' } }).ok, 'команды: пустое название — ошибка');
  const k = fmust('saveTeam', { token: T, team: { name: 'Кухня' }, members: [s1.id, s2.id] });
  ok(/^[a-z0-9]{8}$/.test(k.team.id) && k.team.color, 'команды: создана с id и цветом');
  eq(k.staff.filter((x) => x.teamId === k.team.id).map((x) => x.name).sort(), ['Аня', 'Боря'], 'команды: состав записан');
  eq(fcall('saveTeam', { token: T, team: { name: 'кухня' } }).error, 'Команда «Кухня» уже есть', 'команды: повтор названия без учёта регистра');
  const before = JSON.stringify(fs.all('staff'));
  ok(!fcall('saveTeam', { token: T, team: { name: 'Зал' }, members: [s3.id, 'nope'] }).ok, 'команды: неизвестный сотрудник — ошибка');
  ok(JSON.stringify(fs.all('staff')) === before && fmust('adminInit', { token: T }).settings.teamsList.length === 1, 'команды: при ошибке ничего не записано');
  const z = fmust('saveTeam', { token: T, team: { name: 'Зал', color: '#27AE60' }, members: [s3.id, s2.id] });
  eq(z.staff.map((x) => [x.name, x.teamId === z.team.id ? 'Зал' : x.teamId === k.team.id ? 'Кухня' : '']).sort(), [['Аня', 'Кухня'], ['Боря', 'Зал'], ['Вика', 'Зал']], 'команды: сотрудник переходит из команды в команду');
  const r = fmust('saveTeam', { token: T, team: { id: k.team.id, name: 'Кухня и мойка' }, members: [] });
  eq([r.team.id, r.team.name, r.team.color], [k.team.id, 'Кухня и мойка', k.team.color], 'команды: переименование сохраняет id и цвет');
  eq(r.staff.find((x) => x.id === s1.id).teamId, '', 'команды: пустой состав — все вышли');
  eq(fmust('saveTeam', { token: T, team: { id: k.team.id, name: 'Кухня' } }).staff.find((x) => x.id === s2.id).teamId, z.team.id, 'команды: без members состав не меняется');
  eq(fmust('saveStaff', { token: T, staff: { id: s1.id, name: 'Аня', teamId: k.team.id } }).staff.teamId, k.team.id, 'команды: команда из карточки сотрудника');
  eq(fmust('saveStaff', { token: T, staff: { id: s1.id, name: 'Аня Ким' } }).staff.teamId, k.team.id, 'команды: правка без teamId команду не сбрасывает');
  eq(fcall('saveStaff', { token: T, staff: { id: s1.id, name: 'Аня', teamId: 'zzzzzzzz' } }).error, 'Команда не найдена — обновите страницу', 'команды: неизвестная команда — ошибка');
  eq(fcall('saveTeam', { token: T, team: { id: 'zzzzzzzz', name: 'X' } }).error, 'Команда не найдена — обновите страницу', 'команды: правка несуществующей — ошибка');
  const d = fmust('deleteTeam', { token: T, id: z.team.id });
  eq(d.settings.teamsList.map((t) => t.name), ['Кухня'], 'команды: удалена');
  eq(d.staff.filter((x) => x.teamId).map((x) => x.name), ['Аня Ким'], 'команды: участники удалённой — без команды, сами остались');
  ok(fcall('deleteTeam', { token: T, id: z.team.id }).ok, 'команды: повторное удаление не ошибка');
  ok(!JSON.stringify(fmust('login', { pin: fmust('resetPin', { token: T, id: s1.id }).pin }).worker).includes('teamId'), 'команды: сотруднику teamId не уходит');
  fs.update('settings', 'teams', { id: 'teams', value: 'не json' });
  eq(fmust('adminInit', { token: T }).settings.teamsList, [], 'команды: испорченный список — пусто, без падения');
  eq(fmust('exportAll', { token: T }).staff.find((x) => x.id === s1.id).teamId, k.team.id, 'команды: в выгрузке есть teamId');
}

// Команды: состав разницей, копирование недели и лист ведомости по команде, выключение хранилищем
{
  let exported = null;
  const fs = Core.memoryStore({});
  const fc = Core.createCore(fs, { now: () => NOW, randomBytes: (n) => Array.from(randomBytes(n)), exportPayroll: (data) => { exported = data; return { sheetName: 'x' }; } });
  const fcall = (action, payload = {}) => fc.handle(Object.assign({ action }, payload));
  const fmust = (action, payload) => { const r = fcall(action, payload); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  fc.setAdminPassword('secret123');
  const T = fmust('adminLogin', { login: 'admin', password: 'secret123' }).token;
  const p = ['Аня', 'Боря', 'Вика', 'Гоша'].map((name) => fmust('saveStaff', { token: T, staff: { name, payType: 'shift', rate: 1000, startDate: '2026-11-01' } }).staff);
  const k = fmust('saveTeam', { token: T, team: { name: 'Точка 1' }, add: [p[0].id, p[1].id] }).team;
  const teamOf = () => Object.fromEntries(fmust('adminInit', { token: T }).staff.map((x) => [x.name, x.teamId === k.id ? 1 : 0]));
  eq(teamOf(), { 'Аня': 1, 'Боря': 1, 'Вика': 0, 'Гоша': 0 }, 'команды: add добавляет');
  // С другого устройства добавили Вику; окно со старым списком убирает Борю — Вика остаётся
  fmust('saveTeam', { token: T, team: { id: k.id, name: 'Точка 1' }, add: [p[2].id] });
  fmust('saveTeam', { token: T, team: { id: k.id, name: 'Точка 1' }, remove: [p[1].id] });
  eq(teamOf(), { 'Аня': 1, 'Боря': 0, 'Вика': 1, 'Гоша': 0 }, 'команды: remove не трогает добавленных с другого устройства');
  const z = fmust('saveTeam', { token: T, team: { name: 'Точка 2' }, add: [p[3].id] }).team;
  fmust('saveTeam', { token: T, team: { id: z.id, name: 'Точка 2' }, remove: [p[0].id] });
  eq(teamOf()['Аня'], 1, 'команды: remove человека из чужой команды ничего не меняет');
  ok(!fcall('saveTeam', { token: T, team: { id: k.id, name: 'Точка 1' }, add: 'x' }).ok, 'команды: add не массив — ошибка');
  // Копирование недели только для команды
  ['2026-11-02', '2026-11-03'].forEach((date) => p.forEach((x) => fmust('saveShift', { token: T, shift: { staffId: x.id, date, start: '09:00', end: '18:00', breakMin: 60 } })));
  fmust('saveShift', { token: T, shift: { staffId: p[3].id, date: '2026-11-10', start: '10:00', end: '19:00', breakMin: 0 } });
  const cw = fmust('copyWeek', { token: T, from: '2026-11-02', to: '2026-11-09', replace: true, staffIds: [p[0].id, p[2].id] });
  eq([cw.shifts.length, cw.removed.length], [4, 0], 'copyWeek: только люди команды');
  const nov10 = fs.all('shifts').filter((x) => x.date >= '2026-11-09' && x.date <= '2026-11-15');
  ok(nov10.some((x) => x.staffId === p[3].id && x.start === '10:00') && !nov10.some((x) => x.staffId === p[1].id), 'copyWeek: замена не трогает другие команды');
  eq(fcall('copyWeek', { token: T, from: '2026-11-16', to: '2026-11-23', staffIds: [p[0].id] }).error, 'У этой команды на неделе-образце нет смен', 'copyWeek: у команды нет смен — понятная ошибка');
  ok(!fcall('copyWeek', { token: T, from: '2026-11-02', to: '2026-11-09', staffIds: 'x' }).ok, 'copyWeek: staffIds не массив — ошибка');
  // Лист ведомости по команде
  fmust('exportSheet', { token: T, from: '2026-11-01', to: '2026-11-30', staffIds: [p[0].id, p[2].id], label: 'Точка: 1 / [центр]' });
  eq([exported.rows.map((r) => r.name).sort(), exported.totals.shifts, exported.label], [['Аня', 'Вика'], exported.rows.reduce((a, r) => a + r.shifts, 0), 'Точка 1  центр'], 'exportSheet: только команда, итоги по ней, безопасная подпись');
  fmust('exportSheet', { token: T, from: '2026-11-01', to: '2026-11-30' });
  eq([exported.rows.length, exported.label], [4, ''], 'exportSheet: без staffIds — все');
  // Хранилище без колонки teamId (Google-таблица со своей колонкой владельца)
  fs.hasColumn = () => false;
  const st = fmust('adminInit', { token: T }).settings;
  ok(!st.teamsList && /Команды выключены/.test(st.teamsOff), 'команды: выключены хранилищем — teamsList нет, причина есть');
  ok(/Команды выключены/.test(fcall('saveTeam', { token: T, team: { name: 'Новая' } }).error) && /Команды выключены/.test(fcall('deleteTeam', { token: T, id: k.id }).error), 'команды: выключены — saveTeam и deleteTeam отвечают причиной');
  ok(fcall('saveStaff', { token: T, staff: { id: p[1].id, name: 'Боря', teamId: k.id } }).ok, 'команды: выключены — saveStaff с teamId не падает');
  delete fs.hasColumn;
  eq(teamOf()['Боря'], 0, 'команды: выключены — teamId не записан');
}

console.log(`\nТесты ядра: пройдено ${passed}, ошибок ${failed}`);
process.exit(failed ? 1 : 0);
