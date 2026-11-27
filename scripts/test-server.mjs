// Тесты облачного сервера «Смены» без сети и без Cloudflare: node scripts/test-server.mjs
// SQLite Durable Object заменяем настоящим SQLite из Node (node:sqlite, в памяти),
// модуль cloudflare:workers — заглушкой, DO-заглушки (stub) — прокси с асинхронными вызовами и копированием данных, как у RPC.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes as nodeRandomBytes } from 'node:crypto';

const STUB_URL = 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: STUB_URL, shortCircuit: true };
    return next(specifier, context);
  }
});

const { createChunkStore, createTables, chunkKey, bucketOf, utf8Length, MAX_CHUNK_BYTES, TOO_BIG_MESSAGE } = await import('../server/src/chunk-store.js');
const { RegistryLogic, BIZ_RE, LIMITS, MESSAGES, ORPHAN_GRACE_MS, normBiz, ipKey, p48Of, isQuotaError } = await import('../server/src/registry.js');
const { BusinessLogic, normRecovery, normBusinessName } = await import('../server/src/business.js');
const { default: worker, Registry, Business } = await import('../server/src/index.js');

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) passed++; else { failed++; console.log('✗', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b }); }
const rb = (n) => Array.from(nodeRandomBytes(n));

/* ---------------- Поддельное хранилище Durable Object на node:sqlite ---------------- */
// Исчерпан бесплатный лимит записей Cloudflare (на весь аккаунт): запись падает, чтение работает
const QUOTA = { on: false };
const QUOTA_MESSAGE = 'Exceeded allowed rows written in Durable Objects free tier.';
function fakeCtx() {
  const state = { db: new DatabaseSync(':memory:'), rowsRead: 0, rowsWritten: 0, inTx: false, log: [] };
  const cursor = (rows) => ({ toArray: () => rows, one: () => { if (rows.length !== 1) throw new Error('ожидалась одна строка'); return rows[0]; }, [Symbol.iterator]: () => rows[Symbol.iterator]() });
  const sql = {
    exec(query, ...bindings) {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(query)) throw new Error('В Durable Object транзакции — только через transactionSync');
      bindings.forEach((b) => { if (b === undefined) throw new Error('undefined в параметрах SQL: ' + query); });
      if (QUOTA.on && /^\s*(INSERT|UPDATE|DELETE)\b/i.test(query)) throw new Error(QUOTA_MESSAGE);
      state.log.push(query);
      const st = state.db.prepare(query);
      if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) {
        const rows = st.all(...bindings).map((r) => Object.assign({}, r));
        state.rowsRead += rows.length;
        return cursor(rows);
      }
      const r = st.run(...bindings);
      if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(query)) state.rowsWritten += Number(r.changes);
      return cursor([]);
    }
  };
  const storage = {
    sql,
    transactionSync(fn) {
      if (state.inTx) throw new Error('вложенная transactionSync');
      state.inTx = true;
      state.db.exec('BEGIN');
      try { const r = fn(); state.db.exec('COMMIT'); return r; } catch (e) { state.db.exec('ROLLBACK'); throw e; } finally { state.inTx = false; }
    },
    async deleteAll() {
      const tables = state.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      tables.forEach((t) => state.db.exec('DROP TABLE "' + t.name + '"'));
    }
  };
  const tables = () => state.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  return { storage, state, tables };
}
const chunkRows = (ctx) => ctx.state.db.prepare('SELECT key, data FROM chunks ORDER BY key').all().map((r) => ({ key: r.key, rows: JSON.parse(r.data) }));

/* ================= 1. Хранилище блоками ================= */
{
  const ctx = fakeCtx();
  createTables(ctx.storage.sql);
  const tx = (fn) => ctx.storage.transactionSync(fn);
  const s = createChunkStore(ctx.storage.sql, { transaction: tx });

  eq(chunkKey('staff', { id: 'x' }), 'staff|_|0', 'ключ блока для таблицы без даты');
  eq(chunkKey('entries', { id: 'abc', date: '2026-11-05' }), 'entries|2026-11|' + bucketOf('abc'), 'ключ блока: таблица|месяц|корзина');
  eq(chunkKey('shifts', { id: 'abc', date: '' }), 'shifts|_|' + bucketOf('abc'), 'нет даты — месяц «_»');
  const sample = Array.from({ length: 40 }, (_, i) => 'id' + i * 7);
  ok([0, 1, 2, 3].every((b) => sample.some((id) => bucketOf(id) === b)) && sample.every((id) => bucketOf(id) >= 0 && bucketOf(id) < 4), 'корзины 0–3, все используются');
  eq(utf8Length('aя€😀'), 1 + 2 + 3 + 4, 'длина UTF-8');

  s.insert('staff', { id: 's1', name: 'Аня', _evil: 'x' });
  eq(ctx.state.rowsWritten, 1, 'вставка вне lock — сразу одна строка SQLite');
  eq(chunkRows(ctx), [{ key: 'staff|_|0', rows: [{ id: 's1', name: 'Аня', _q: 1 }] }], 'служебное поле _q внутри блока, чужие поля с «_» вырезаны');
  eq(s.all('staff'), [{ id: 's1', name: 'Аня' }], 'наружу _q не отдаётся');

  // Вставки в разные месяцы вперемешку — порядок вставки сохраняется и после холодного старта
  const ids = [];
  s.lock(() => {
    for (let i = 0; i < 12; i++) {
      const id = 'e' + i;
      ids.push(id);
      s.insert('entries', { id, date: i % 2 ? '2026-12-0' + (1 + (i % 9)) : '2026-11-1' + (i % 9), n: i });
    }
  });
  const keys = chunkRows(ctx).filter((c) => c.key.startsWith('entries|')).map((c) => c.key);
  ok(keys.length > 2 && keys.every((k) => /^entries\|2026-1[12]\|[0-3]$/.test(k)), 'табель разложен по месяцам и корзинам', keys);
  eq(s.stats.flushes, 2, 'lock: одна запись на все вставки');
  const cold = createChunkStore(ctx.storage.sql, { transaction: tx });
  const before = ctx.state.rowsRead;
  eq(cold.all('entries').map((r) => r.id), ids, 'холодный старт: строки по порядку вставки (_q)');
  eq(ctx.state.rowsRead - before, keys.length, 'холодный старт: читаем блоки, а не строки');
  eq(cold.all('staff')[0], { id: 's1', name: 'Аня' }, 'другая таблица читается отдельно');

  // Перенос между месяцами
  const w0 = ctx.state.rowsWritten;
  const moved = cold.all('entries').find((r) => r.id === 'e0');
  const oldKey = chunkKey('entries', moved);
  cold.update('entries', 'e0', Object.assign({}, moved, { date: '2027-01-15' }));
  const after = chunkRows(ctx);
  ok(after.some((c) => c.key === chunkKey('entries', { id: 'e0', date: '2027-01-15' }) && c.rows.some((r) => r.id === 'e0' && r._q === 1)), 'update с другой датой переносит строку в другой блок, _q сохраняется');
  ok(!after.some((c) => c.key === oldKey && c.rows.some((r) => r.id === 'e0')), 'из старого блока строка ушла');
  ok(ctx.state.rowsWritten - w0 <= 2, 'перенос — не больше двух строк SQLite');
  eq(cold.all('entries').map((r) => r.id), ids, 'после переноса порядок прежний');

  // Удаление: пустой блок удаляется
  const lone = createChunkStore(ctx.storage.sql, { transaction: tx });
  lone.insert('adjustments', { id: 'a1', date: '2026-10-01', amount: '5' });
  const k1 = chunkKey('adjustments', { id: 'a1', date: '2026-10-01' });
  ok(chunkRows(ctx).some((c) => c.key === k1), 'блок начислений создан');
  lone.remove('adjustments', 'a1');
  ok(!chunkRows(ctx).some((c) => c.key === k1), 'пустой блок удалён');
  lone.insertMany('adjustments', [{ id: 'a2', date: '2026-10-02' }, { id: 'a3', date: '2026-10-03' }, { id: 'a4', date: '2026-10-04' }]);
  lone.removeMany('adjustments', ['a2', 'a4']);
  eq(createChunkStore(ctx.storage.sql).all('adjustments').map((r) => r.id), ['a3'], 'removeMany');
  lone.update('adjustments', 'nope', { id: 'nope', date: '2026-10-01' });
  eq(createChunkStore(ctx.storage.sql).all('adjustments').map((r) => r.id), ['a3'], 'update несуществующей строки ничего не добавляет');

  // Приватные значения
  const w1 = ctx.state.rowsWritten;
  lone.setPrivate('k', 'v');
  lone.setPrivate('k', 'v');
  eq(ctx.state.rowsWritten - w1, 1, 'setPrivate пишет сразу, то же значение не переписывает');
  eq(createChunkStore(ctx.storage.sql).getPrivate('k'), 'v', 'getPrivate после холодного старта');
  eq(lone.getPrivate('нет'), null, 'нет ключа — null');

  // lock: ошибка внутри всё равно сбрасывает накопленное (как memoryStore — без отката)
  try { lone.lock(() => { lone.insert('settings', { id: 'x', value: '1' }); throw new Error('стоп'); }); } catch (e) { /* ждали */ }
  eq(createChunkStore(ctx.storage.sql).all('settings'), [{ id: 'x', value: '1' }], 'lock: записанное до ошибки сохранено');

  // Предел блока 1,9 МБ
  const big = createChunkStore(ctx.storage.sql, { transaction: tx });
  const chunk = 'я'.repeat(100000); // 200 КБ в UTF-8
  let err = null, n = 0;
  try { for (n = 0; n < 12; n++) big.insert('staff', { id: 'big' + n, note: chunk }); } catch (e) { err = e; }
  ok(err && err.isApp && err.code === 'bad' && err.message === TOO_BIG_MESSAGE, 'блок больше 1,9 МБ — ошибка «Слишком много данных за месяц»', err && err.message);
  ok(n >= 8 && n <= 9 && MAX_CHUNK_BYTES === 1900000, 'ошибка — на границе 1,9 МБ', n);
  const staffChunk = chunkRows(ctx).find((c) => c.key === 'staff|_|0');
  eq(staffChunk.rows.length, n + 1, 'лишняя строка в базу не попала');
  eq(big.all('staff').length, n + 1, 'кеш после ошибки перечитан из базы');
  big.removeMany('staff', big.all('staff').filter((r) => r.id.startsWith('big')).map((r) => r.id));
  eq(createChunkStore(ctx.storage.sql).all('staff').map((r) => r.id), ['s1'], 'после чистки — как было');
}

/* ================= 2. Компания: ядро поверх блоков ================= */
const DAY = 86400000;
{
  let now = Date.UTC(2026, 10, 13, 4, 0); // 13.11.2026 10:00 по Бишкеку
  const ctx = fakeCtx();
  const biz = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });

  ok(!biz.isReady(), 'новый объект компании — не создан');
  eq(await biz.handle({ action: 'info' }, '1.1.1.1'), { ok: false, error: 'Компания не найдена. Проверьте код компании.', code: 'nobiz' }, 'неизвестная компания — nobiz');
  eq(ctx.tables(), [], 'опечатка в коде компании не создаёт таблиц');
  eq(ctx.state.log.filter((q) => !/^\s*SELECT/i.test(q)), [], 'и ничего не пишет');

  eq((await biz.init({ businessName: 'Кофейня', login: 'ab', password: 'secret123' })).code, 'bad', 'init: неверный логин');
  eq(ctx.tables(), [], 'init с ошибкой в данных ничего не создаёт');

  const w0 = ctx.state.rowsWritten;
  const reg = await biz.init({ businessName: '  Кофейня  «Тест» ', login: ' Owner@Mail ', password: 'secret123', tzOffset: 300 });
  ok(reg.ok, 'init: компания создана', reg);
  eq([reg.data.role, reg.data.name, reg.data.adminLogin, reg.data.businessName], ['admin', 'Кофейня «Тест»', 'owner@mail', 'Кофейня «Тест»'], 'init: ответ');
  ok(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(reg.data.recoveryCode), 'код восстановления XXXX-XXXX-XXXX', reg.data.recoveryCode);
  ok(ctx.state.rowsWritten - w0 <= 12, 'создание компании — около десятка строк', ctx.state.rowsWritten - w0);
  eq(ctx.tables(), ['chunks', 'priv'], 'таблицы chunks и priv');
  const privAll = JSON.stringify(ctx.state.db.prepare('SELECT * FROM priv').all());
  ok(!privAll.includes('secret123') && !privAll.includes(reg.data.recoveryCode) && !privAll.includes(normRecovery(reg.data.recoveryCode)), 'пароль и код восстановления только хешами');
  { const e = console.error; console.error = () => {}; eq((await biz.init({ businessName: 'Ещё', login: 'other', password: 'secret123' })).code, 'server', 'повторный init отклонён'); console.error = e; }

  const token = reg.data.token;
  const call = async (action, payload = {}, ip = '1.1.1.1') => biz.handle(Object.assign({ action }, payload), ip);
  const must = async (action, payload, ip) => { const r = await call(action, payload, ip); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  const writes = async (fn) => { const a = ctx.state.rowsWritten; await fn(); return ctx.state.rowsWritten - a; };

  eq((await must('adminInit', { token })).settings.tzOffset, '300', 'часовой пояс из регистрации');
  let st;
  eq(await writes(async () => { st = await must('saveStaff', { token, staff: { name: 'Аня', payType: 'hour', rate: 200 } }); }), 1, 'saveStaff — 1 строка');
  const shiftWrites = await writes(() => must('saveShift', { token, shift: { staffId: st.staff.id, date: '2026-11-13', start: '09:00', end: '18:00', breakMin: 60 } }));
  eq(shiftWrites, 1, 'saveShift — 1 строка');
  let wl;
  // Перед проверкой кода — одна запись «запись работает» (economy-2): при исчерпанном лимите вход закрыт
  eq(await writes(async () => { wl = await must('login', { pin: st.pin }); }), 1, 'вход сотрудника — одна строка (проверка записи)');
  now += 5 * 60000;
  eq(await writes(() => must('clockIn', { token: wl.token })), 1, 'clockIn — 1 строка');
  now += 8 * 3600000;
  eq(await writes(() => must('clockOut', { token: wl.token })), 1, 'clockOut — 1 строка');
  eq(await writes(() => must('payroll', { token, from: '2026-11-01', to: '2026-11-30' })), 0, 'ведомость — без записей');
  eq(await writes(() => must('saveSettings', { token, settings: { lateGrace: 10, currency: 'тг' } })), 1, 'saveSettings — 1 строка');
  // Выгрузка уходит из объекта компании готовой строкой JSON (Worker её не разбирает)
  const exRes = await call('exportAll', { token });
  ok(exRes.ok && typeof exRes.json === 'string' && exRes.data === undefined, 'exportAll: объект компании отдаёт строку JSON', Object.keys(exRes));
  const ex = JSON.parse(exRes.json);
  eq([ex.staff.length, ex.shifts.length, ex.entries.length], [1, 1, 1], 'exportAll через объект компании');
  const leak = JSON.stringify([ex, await must('range', { token, from: '2026-11-01', to: '2026-11-30' }), await must('adminInit', { token })]);
  ok(!leak.includes('"_q"') && !leak.includes('pinHash'), 'наружу не уходят _q и хеши кодов');

  // Холодный старт: читаем десятки строк, а не тысячи
  const biz2 = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const r0 = ctx.state.rowsRead;
  ok((await biz2.handle({ action: 'dashboard', token }, 'x')).ok, 'холодный старт: дашборд');
  ok(ctx.state.rowsRead - r0 < 30, 'холодный старт читает мало строк', ctx.state.rowsRead - r0);

  // Ошибка ядра «на сервере» не отдаёт подробностей
  const origErr = console.error; console.error = () => {};
  const badStore = biz2.store; const origAll = badStore.all;
  badStore.all = () => { throw new Error('секретная подробность'); };
  const se = await biz2.handle({ action: 'adminInit', token }, 'x');
  badStore.all = origAll; console.error = origErr;
  eq(se, { ok: false, error: 'Ошибка на сервере. Попробуйте ещё раз.', code: 'server' }, 'ошибка сервера без подробностей');

  // Лимит неверных кодов сотрудников с адреса: 20 за 15 минут (поверх лимита ядра 10 за 10 минут)
  let code;
  for (let i = 0; i < 10; i++) code = (await call('login', { pin: '000001' }, '9.9.9.9')).code;
  eq(code, 'pin', '10 неверных кодов — ещё «неверный код»');
  eq((await call('login', { pin: '000001' }, '9.9.9.9')).code, 'throttle', 'дальше — пауза ядра по компании');
  now += 10 * 60000 + 1000;
  for (let i = 0; i < 10; i++) code = (await call('login', { pin: '000001' }, '9.9.9.9')).code;
  eq(code, 'pin', 'через 10 минут ядро снова проверяет');
  now += 60000;
  const lim = await call('login', { pin: st.pin }, '9.9.9.9');
  eq(lim.code, 'limit', '20 неверных за 15 минут с адреса — limit даже для верного кода');
  ok(/^Слишком много неверных кодов с этой сети \(Wi-Fi или мобильный интернет\)\. Попробуйте через \d+ мин\.$/.test(lim.error), 'текст — про сеть, а не «адрес» (ux-4)', lim.error);
  ok((await call('login', { pin: st.pin }, '8.8.8.8')).code !== 'limit', 'лимит адреса не трогает другой адрес (там действует только пауза ядра)');
  now += 15 * 60000;
  ok((await call('login', { pin: st.pin }, '9.9.9.9')).ok, 'через 15 минут адрес снова пускают');

  // Новый код восстановления
  eq((await call('newRecoveryCode', { token: 'x.y', password: 'secret123' })).code, 'auth', 'newRecoveryCode: без входа — auth');
  eq((await call('newRecoveryCode', { token, password: 'wrong' })).code, 'password', 'newRecoveryCode: неверный пароль — password (не выкидывает из кабинета)');
  const nr = await must('newRecoveryCode', { token, password: 'secret123' });
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(nr.recoveryCode) && nr.recoveryCode !== reg.data.recoveryCode, 'newRecoveryCode: новый код');

  // Восстановление
  const rec = (p, ip = '7.7.7.7') => biz.recover(Object.assign({ login: 'owner@mail', newPassword: 'brandnew1' }, p), ip);
  eq((await rec({ recoveryCode: reg.data.recoveryCode })).error, 'Неверный логин или код восстановления', 'старый код после выпуска нового не подходит');
  eq((await rec({ recoveryCode: nr.recoveryCode, newPassword: '123' })).code, 'bad', 'короткий новый пароль — bad');
  eq((await rec({ recoveryCode: nr.recoveryCode, login: 'чужой' })).code, 'password', 'чужой логин с верным кодом — общая ошибка');
  for (let i = 0; i < 3; i++) await rec({ recoveryCode: 'AAAA-BBBB-CCCC' });
  eq((await rec({ recoveryCode: nr.recoveryCode }, '6.6.6.6')).code, 'limit', '5 неверных кодов за час на компанию — limit (и с другого адреса)');
  now += 3600000 + 1000;
  const ok1 = await rec({ recoveryCode: nr.recoveryCode.toLowerCase().replace(/-/g, ' ') });
  ok(ok1.ok && ok1.data.role === 'admin' && ok1.data.token, 'через час верный код (регистр и дефисы не важны) — вход', ok1);
  ok(ok1.ok && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(ok1.data.recoveryCode) && ok1.data.recoveryCode !== nr.recoveryCode, 'выдан новый код восстановления');
  eq((await call('adminInit', { token })).code, 'auth', 'старые входы админа сброшены');
  ok((await call('adminInit', { token: ok1.data.token })).ok, 'новый токен работает');
  eq((await call('adminLogin', { login: 'owner@mail', password: 'secret123' })).code, 'password', 'старый пароль больше не подходит');
  ok((await call('adminLogin', { login: 'owner@mail', password: 'brandnew1' })).ok, 'новый пароль подходит');
  eq((await rec({ recoveryCode: nr.recoveryCode })).code, 'password', 'использованный код больше не подходит');

  // Удаление
  const t2 = ok1.data.token;
  eq((await call('deleteBusiness', { token: t2, password: 'brandnew1', confirm: 'Кофейня' })).code, 'bad', 'deleteBusiness: неточное название — bad');
  eq((await call('deleteBusiness', { token: t2, password: 'nope', confirm: 'Кофейня «Тест»' })).code, 'password', 'deleteBusiness: неверный пароль');
  eq((await call('deleteBusiness', { token: 'bad', password: 'brandnew1', confirm: 'Кофейня «Тест»' })).code, 'auth', 'deleteBusiness: без входа');
  eq(await call('deleteBusiness', { token: t2, password: 'brandnew1', confirm: ' Кофейня «Тест» ' }), { ok: true, data: { ok: true } }, 'deleteBusiness: удалено');
  eq(ctx.tables(), [], 'deleteAll: таблиц не осталось');
  eq((await call('info')).code, 'nobiz', 'после удаления — nobiz');

  // Сбой посреди init — недоделанная компания стирается
  const ctx3 = fakeCtx();
  let calls = 0;
  const flaky = (n) => { if (++calls > 2) throw new Error('сбой генератора'); return rb(n); };
  const biz3 = new BusinessLogic(ctx3, {}, { now: () => now, randomBytes: flaky });
  console.error = () => {};
  const r3 = await biz3.init({ businessName: 'Сбой', login: 'crash', password: 'secret123' });
  console.error = origErr;
  eq(r3.code, 'server', 'init со сбоем — ошибка сервера');
  eq(ctx3.tables(), [], 'init со сбоем не оставляет таблиц');
  ok(!biz3.isReady(), 'и компания не считается созданной');
}

/* ================= 2b. Пауза после неверных паролей в кабинете ================= */
// Украденный токен не должен давать бесконечно подбирать пароль через newRecoveryCode, deleteBusiness, changeCredentials
{
  let now = Date.UTC(2026, 10, 13, 4, 0);
  const ctx = fakeCtx();
  const biz = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const reg = await biz.init({ businessName: 'Пауза', login: 'pause.owner', password: 'secret123' });
  ok(reg.ok, 'компания для проверки паузы');
  const token = reg.data.token;
  const call = (action, p = {}) => biz.handle(Object.assign({ action }, p), '1.1.1.1');
  const writes = async (fn) => { const a = ctx.state.rowsWritten; await fn(); return ctx.state.rowsWritten - a; };
  const failsPw = () => { const r = ctx.state.db.prepare("SELECT value FROM priv WHERE key = 'fails_pw'").get(); return r ? JSON.parse(r.value) : null; };

  eq(await biz.precheckAdmin({ token, oldPassword: 'secret123' }), { ok: true }, 'precheckAdmin: верный токен и пароль');
  eq(failsPw(), null, 'удачная проверка без ошибок не трогает счётчик');
  eq((await biz.precheckAdmin({ token: 'x.y', oldPassword: 'secret123' })).code, 'auth', 'precheckAdmin: без входа — auth');
  eq(await writes(async () => {
    eq(await biz.precheckAdmin({ token, oldPassword: 'nope' }), { ok: false, error: 'Текущий пароль неверный', code: 'password' }, 'precheckAdmin: неверный пароль — текст как у ядра');
  }), 2, 'неверный пароль — проверка записи и строка счётчика');
  eq((await new BusinessLogic(fakeCtx(), {}, { now: () => now, randomBytes: rb }).precheckAdmin({ token, oldPassword: 'secret123' })).code, 'nobiz', 'precheckAdmin в несозданной компании — nobiz');
  eq(await writes(() => biz.precheckAdmin({ token, oldPassword: 'secret123' })), 2, 'верный пароль после ошибки обнуляет счётчик (и проверка записи)');
  eq(failsPw(), [], 'счётчик пуст');

  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await call('newRecoveryCode', { token, password: 'bad' + i })).code);
  for (let i = 0; i < 3; i++) codes.push((await call('deleteBusiness', { token, password: 'bad' + i, confirm: 'Пауза' })).code);
  for (let i = 0; i < 3; i++) codes.push((await call('changeCredentials', { token, oldPassword: 'bad' + i, newPassword: 'whatever1' })).code);
  eq(codes, Array(10).fill('password'), '10 неверных паролей в кабинете — пока «неверный пароль»');
  const lim = await call('newRecoveryCode', { token, password: 'secret123' });
  ok(lim.code === 'limit' && /Попробуйте через \d+ мин\./.test(lim.error), '11-я попытка — пауза даже с верным паролем', lim);
  eq((await call('deleteBusiness', { token, password: 'secret123', confirm: 'Пауза' })).code, 'limit', 'пауза действует на удаление кабинета');
  eq((await call('changeCredentials', { token, oldPassword: 'secret123', newPassword: 'whatever1' })).code, 'limit', 'и на смену пароля');
  eq((await biz.precheckAdmin({ token, oldPassword: 'secret123' })).code, 'limit', 'и на проверку перед сменой логина');
  eq(await writes(() => call('newRecoveryCode', { token, password: 'bad' })), 0, 'во время паузы ничего не пишем');
  eq((await call('newRecoveryCode', { token: 'x.y', password: 'secret123' })).code, 'auth', 'без входа — auth, а не пауза');
  ok((await call('adminInit', { token })).ok, 'пауза не выкидывает из кабинета');
  ok((await call('info')).ok, 'компания на месте');

  now += 3600000 + 1000;
  const nr = await call('newRecoveryCode', { token, password: 'secret123' });
  ok(nr.ok, 'через час верный пароль проходит', nr);
  eq(failsPw(), [], 'удачная проверка обнуляет счётчик');

  // Восстановление пароля снимает и эту паузу
  await call('newRecoveryCode', { token, password: 'wrong' });
  eq(failsPw().length, 1, 'ошибка записана');
  const rec = await biz.recover({ login: 'pause.owner', recoveryCode: nr.data.recoveryCode, newPassword: 'brandnew1' }, '2.2.2.2');
  ok(rec.ok, 'восстановление', rec);
  eq(failsPw(), [], 'восстановление обнуляет паузу паролей');
  const cc = await call('changeCredentials', { token: rec.data.token, oldPassword: 'brandnew1', newPassword: 'brandnew2' });
  ok(cc.ok && cc.data.token, 'смена пароля после восстановления', cc);
}

/* ================= 3. Реестр ================= */
{
  let now = Date.UTC(2026, 10, 13, 4, 0);
  const ctx = fakeCtx();
  let script = [];
  const randomBytes = (n) => (script.length ? script.shift() : rb(n));
  const r = new RegistryLogic(ctx, {}, { now: () => now, randomBytes });
  const bytesFor = (code) => Array.from(code).map((ch) => '23456789abcdefghjkmnpqrstuvwxyz'.indexOf(ch)).concat([0, 0, 0, 0, 0, 0]);

  const a = r.create(' Owner ', '1.1.1.1');
  ok(a.ok && BIZ_RE.test(a.biz), 'create: код компании из 6 символов алфавита', a);
  eq(r.create('OWNER', '2.2.2.2'), { ok: false, error: 'Этот логин уже занят', code: 'taken' }, 'логин занят (регистр не важен)');
  eq(r.create('demo', '2.2.2.2').code, 'taken', 'demo зарезервирован');
  eq(r.create('Admin', '2.2.2.2').code, 'taken', 'admin зарезервирован');
  eq(r.create('ab', '2.2.2.2').code, 'bad', 'короткий логин — bad');
  eq(r.create('плохой логин', '2.2.2.2').code, 'bad', 'пробел в логине — bad');
  ok(r.create('кафе.бишкек', '2.2.2.2').ok, 'кириллица и точка — можно');

  // 5 регистраций в сутки с адреса
  for (let i = 2; i <= 5; i++) ok(r.create('user' + i, '1.1.1.1').ok, 'регистрация ' + i + ' с адреса');
  eq(r.create('user6', '1.1.1.1'), { ok: false, error: 'Слишком много регистраций, попробуйте завтра', code: 'limit' }, '6-я регистрация с адреса — limit');
  ok(r.create('user6', '3.3.3.3').ok, 'с другого адреса можно');
  now += DAY + 1000;
  ok(r.create('user7', '1.1.1.1').ok, 'через сутки снова можно');

  // Уникальность и повтор кода
  script = [bytesFor(a.biz), bytesFor('zzzzzz')];
  const b = r.create('collide', '4.4.4.4');
  eq(b.biz, 'zzzzzz', 'занятый код компании не выдаётся повторно');
  r.drop(b.biz);
  script = [bytesFor('zzzzzz'), bytesFor('yyyyyy')];
  eq(r.create('collide2', '4.4.4.4').biz, 'yyyyyy', 'код удалённой компании не выдаётся');

  // 500 регистраций в сутки всего
  now += DAY + 1000;
  const lim0 = Number(ctx.state.db.prepare('SELECT COUNT(*) AS n FROM logins').get().n);
  for (let i = 0; i < LIMITS.regAll.max; i++) {
    const res = r.create('bulk' + i, '10.0.' + Math.floor(i / 250) + '.' + (i % 250));
    if (!res.ok) { ok(false, 'массовая регистрация ' + i, res); break; }
  }
  eq(r.create('bulk-over', '11.0.0.1').code, 'limit', '501-я регистрация за сутки — limit');
  eq(Number(ctx.state.db.prepare('SELECT COUNT(*) AS n FROM logins').get().n), lim0 + LIMITS.regAll.max, 'лишних логинов не появилось');

  // resolve
  const resolved = r.resolve(' OWNER ', '5.5.5.5');
  eq(resolved, { ok: true, biz: a.biz, login: 'owner', createdAt: resolved.createdAt }, 'resolve: логин → компания');
  ok(resolved.createdAt > 0 && resolved.createdAt <= now, 'resolve: когда создана компания', resolved.createdAt);
  const unkCount = (ip) => { const row = ctx.state.db.prepare('SELECT count FROM limits WHERE key = ?').get('unk:ip:' + ip); return row ? Number(row.count) : 0; };
  eq(unkCount('5.5.5.5'), 1, 'resolve сразу считает попытку (security-4)');
  r.refund('5.5.5.5');
  eq(unkCount('5.5.5.5'), 0, 'удачный вход возвращает попытку (refund)');
  r.refund('5.5.5.5');
  eq(unkCount('5.5.5.5'), 0, 'лишний refund не уводит счётчик в минус');
  eq(r.resolve('nobody', '5.5.5.5'), { ok: false, error: 'Неверный логин или пароль', code: 'unknown' }, 'неизвестный логин');
  eq(unkCount('5.5.5.5'), 1, 'неудача — в счётчике');
  for (let i = 0; i < 29; i++) r.resolve('nobody' + i, '5.5.5.5');
  const blocked = r.resolve('nobody', '5.5.5.5');
  ok(blocked.code === 'limit' && /Попробуйте через \d+ мин\./.test(blocked.error), '31-й неизвестный логин с адреса — limit', blocked);
  eq(r.resolve('owner', '5.5.5.5').code, 'limit', 'и известный логин с этого адреса — limit (не выдаём, какие логины есть)');
  ok(r.resolve('owner', '6.6.6.6').ok, 'другой адрес не затронут');
  now += 3600000 + 1000;
  ok(r.resolve('owner', '5.5.5.5').ok, 'через час адрес снова пускают');

  // Варианты написания логина: регистр, пробелы по краям — тот же логин, счётчик не трогают;
  // невидимые символы — другой (неизвестный) логин и идут в счётчик
  const unk = (ip) => { const row = ctx.state.db.prepare('SELECT count FROM limits WHERE key = ?').get('unk:ip:' + ip); return row ? Number(row.count) : 0; };
  eq([r.resolve(' OwNeR\t', '14.14.14.14').biz, r.resolve(' OWNER ', '14.14.14.14').biz, unk('14.14.14.14')], [a.biz, a.biz, 2], 'регистр и пробелы по краям — тот же логин (обе попытки посчитаны)');
  r.refund('14.14.14.14'); r.refund('14.14.14.14');
  eq(unk('14.14.14.14'), 0, 'после удачных входов счётчик пуст');
  eq([r.resolve('owner​', '14.14.14.14').code, r.resolve('o w n e r', '14.14.14.14').code, unk('14.14.14.14')], ['unknown', 'unknown', 2], 'невидимые символы и пробелы внутри — неизвестный логин в счётчике');

  // countFail: неверный пароль или код у существующего логина — тот же счётчик адреса
  for (let i = 0; i < 29; i++) r.countFail('12.12.12.12');
  ok(r.resolve('owner', '12.12.12.12').ok, '29 неверных паролей с адреса — ещё пускаем');
  r.countFail('12.12.12.12');
  eq(r.resolve('owner', '12.12.12.12').code, 'limit', '30 неудач с адреса (неверные пароли) — пауза для всех логинов');
  ok(r.resolve('owner', '13.13.13.13').ok, 'другой адрес не затронут');
  for (let i = 0; i < 15; i++) r.countFail('15.15.15.15');
  for (let i = 0; i < 15; i++) r.resolve('nobody' + i, '15.15.15.15');
  eq(r.resolve('owner', '15.15.15.15').code, 'limit', 'неверные пароли и неизвестные логины считаются вместе');

  // Восстановление: свой лимит адреса 10 в час (неизвестные логины и неверные коды), вход админа он не трогает
  for (let i = 0; i < 6; i++) r.resolve('ghost' + i, '16.16.16.16', 'recover');
  for (let i = 0; i < 4; i++) r.countFail('16.16.16.16', 'recover');
  const recBlocked = r.resolve('owner', '16.16.16.16', 'recover');
  ok(recBlocked.code === 'limit' && /Попробуйте через \d+ мин\./.test(recBlocked.error), '10 неудачных восстановлений с адреса — пауза восстановления', recBlocked);
  ok(r.resolve('owner', '16.16.16.16').ok, 'вход админа с этого адреса работает (общий счётчик 10 из 30)');

  // Коды сотрудников: 20 за 15 минут с адреса по всем компаниям; отдельный счётчик от входа админа
  // pinGate сразу считает попытку (security-4), удачный вход возвращает её
  const pinCount = (ip) => { const row = ctx.state.db.prepare('SELECT count FROM limits WHERE key = ?').get('pin:ip:' + ip); return row ? Number(row.count) : 0; };
  eq(r.pinGate('17.17.17.17'), { ok: true }, 'pinGate: чистый адрес');
  eq(pinCount('17.17.17.17'), 1, 'pinGate посчитал попытку');
  r.refund('17.17.17.17', 'pin');
  eq(pinCount('17.17.17.17'), 0, 'удачный вход вернул попытку');
  for (let i = 0; i < 19; i++) ok(r.pinGate('17.17.17.17').ok, 'попытка ' + (i + 1) + ' без возврата');
  ok(r.pinGate('17.17.17.17').ok, '20-я попытка ещё проходит');
  const pg = r.pinGate('17.17.17.17');
  ok(pg.code === 'limit' && /с этой сети \(Wi-Fi или мобильный интернет\)\. Попробуйте через \d+ мин\./.test(pg.error), '20 неудач с адреса — пауза, текст про сеть, а не «адрес»', pg);
  eq(pinCount('17.17.17.17'), 20, 'отказ по лимиту попытку не считает');
  ok(r.resolve('owner', '17.17.17.17').ok, 'опечатки сотрудников не закрывают вход админу');
  ok(r.pinGate('18.18.18.18').ok, 'другой адрес не затронут');
  now += 15 * 60000 + 1000;
  ok(r.pinGate('17.17.17.17').ok, 'через 15 минут адрес снова пускают');

  // claim / unclaim / keepOnly (новые сутки — общий лимит регистраций снова свободен)
  now += DAY + 1000;
  const c = r.create('second', '7.7.7.7');
  eq(r.claim('owner', c.biz).code, 'taken', 'claim чужого логина — taken');
  eq(r.claim('admin', c.biz).code, 'taken', 'claim зарезервированного — taken');
  eq(r.claim('x', c.biz).code, 'bad', 'claim неверного логина — bad');
  eq(r.claim('second', c.biz), { ok: true, claimed: false, login: 'second' }, 'claim своего логина — ничего не занимаем');
  eq(r.claim(' Second.New ', c.biz), { ok: true, claimed: true, login: 'second.new' }, 'claim нового логина');
  eq(r.resolve('second.new', '7.7.7.7').biz, c.biz, 'на время смены работают оба логина');
  r.unclaim('second.new', c.biz);
  eq(r.resolve('second.new', '7.7.7.7').code, 'unknown', 'unclaim вернул логин');
  r.claim('second.new', c.biz);
  r.keepOnly(c.biz, 'second.new');
  eq([r.resolve('second', '7.7.7.7').code, r.resolve('second.new', '7.7.7.7').biz], ['unknown', c.biz], 'keepOnly: остался только новый логин');
  eq(r.claim('fresh', 'zzzzzz').code, 'nobiz', 'claim для удалённой компании — nobiz');

  // drop
  r.drop(c.biz);
  eq(r.resolve('second.new', '7.7.7.7').code, 'unknown', 'drop: логин освобождён');
  ok(r.create('second.new', '8.8.8.8').ok, 'освобождённый логин можно занять снова');
  ok(ctx.state.db.prepare('SELECT deletedAt FROM businesses WHERE biz = ?').get(c.biz).deletedAt > 0, 'drop: код помечен удалённым');
}

/* ================= 4. Worker: маршруты на поддельных DO ================= */
{
  function namespace(Cls) {
    const objects = new Map();
    const calls = [];
    const ns = {
      objects, calls,
      getByName(name) {
        if (!objects.has(name)) { const ctx = fakeCtx(); objects.set(name, { ctx, obj: new Cls(ctx, env) }); }
        const { obj } = objects.get(name);
        // Как RPC: асинхронно и с копированием аргументов и ответа
        return new Proxy({}, {
          get(_, method) {
            return async (...args) => {
              calls.push({ name, method, args: structuredClone(args) });
              return structuredClone(await obj[method](...structuredClone(args)));
            };
          }
        });
      }
    };
    return ns;
  }
  const env = {};
  env.REGISTRY = namespace(Registry);
  env.BUSINESS = namespace(Business);

  const API = 'https://smena-api.test/api';
  const SITE = 'https://smena-grafik.netlify.app';
  const send = async (body, opts = {}) => {
    const headers = { 'Content-Type': 'text/plain;charset=UTF-8', 'CF-Connecting-IP': opts.ip || '203.0.113.1' };
    if (opts.origin !== null) headers.Origin = opts.origin || SITE;
    const res = await worker.fetch(new Request(opts.url || API, { method: opts.method || 'POST', headers, body: opts.method === 'GET' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }), env);
    const text = res.status === 204 ? '' : await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, headers: res.headers, data };
  };
  const api = async (action, payload = {}, opts) => (await send(Object.assign({ action }, payload), opts)).data;

  // Служебное
  const root = await worker.fetch(new Request('https://smena-api.test/', { method: 'GET' }), env);
  eq([root.status, await root.json()], [200, { ok: true, name: 'smena-api' }], 'GET / — имя сервиса');
  eq(root.headers.get('X-Content-Type-Options'), 'nosniff', 'nosniff');
  eq(root.headers.get('Cache-Control'), 'no-store', 'no-store');
  const pre = await worker.fetch(new Request(API, { method: 'OPTIONS', headers: { Origin: SITE } }), env);
  eq([pre.status, pre.headers.get('Access-Control-Allow-Origin'), pre.headers.get('Vary')], [204, SITE, 'Origin'], 'OPTIONS — 204 с CORS');
  ok(/POST/.test(pre.headers.get('Access-Control-Allow-Methods') || ''), 'OPTIONS — разрешён POST');
  const preBad = await worker.fetch(new Request(API, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env);
  eq([preBad.status, preBad.headers.get('Access-Control-Allow-Origin')], [204, null], 'OPTIONS с чужого сайта — без разрешения');
  const getApi = await send('', { method: 'GET' });
  eq(getApi.status, 405, 'GET /api — 405');
  eq((await send({ action: 'info' }, { url: 'https://smena-api.test/other' })).status, 404, 'чужой путь — 404');

  // CORS для разрешённых адресов
  for (const o of [SITE, 'https://6734ab12cd--smena-grafik.netlify.app', 'http://localhost:8880', 'http://127.0.0.1:8880']) {
    const r = await send({ action: 'info', biz: 'zzzzzz' }, { origin: o });
    eq([r.status, r.headers.get('Access-Control-Allow-Origin')], [200, o], 'CORS разрешён: ' + o);
  }
  for (const o of ['https://evil.example', 'https://smena-grafik.netlify.app.evil.example', 'https://x--smena-grafik.netlify.app.evil.example', 'http://localhost:3000']) {
    const r = await send({ action: 'info', biz: 'zzzzzz' }, { origin: o });
    eq([r.status, r.headers.get('Access-Control-Allow-Origin'), r.data.code], [403, null, 'bad'], 'чужой сайт — 403 без CORS: ' + o);
  }
  eq((await send({ action: 'info', biz: 'zzzzzz' }, { origin: null })).data.code, 'nobiz', 'без Origin (не браузер) — обрабатываем');

  // Разбор запроса
  const huge = await send(JSON.stringify({ action: 'info', pad: 'x'.repeat(70 * 1024) }));
  eq([huge.status, huge.data.ok], [413, false], 'тело больше 64 КБ — 413');
  eq((await send('{не json')).data, { ok: false, error: 'Неверный запрос', code: 'bad' }, 'битый JSON — bad');
  eq((await send('[1,2]')).data.code, 'bad', 'массив вместо объекта — bad');
  eq((await send({ biz: 'zzzzzz' })).data.code, 'bad', 'без action — bad');
  eq((await api('info', { biz: 'abc' })).code, 'nobiz', 'код компании неверного формата — nobiz');
  eq((await api('info', { biz: 'abcde1' })).code, 'nobiz', 'символ не из алфавита — nobiz');
  eq((await api('clockIn', {})).code, 'nobiz', 'без кода компании — nobiz');
  eq(await api('info', { biz: 'zzzzzz' }), { ok: false, error: 'Компания не найдена. Проверьте код компании.', code: 'nobiz' }, 'неизвестная компания — nobiz');
  eq(env.BUSINESS.objects.get('zzzzzz').ctx.tables(), [], 'неизвестная компания не получила хранилища');
  eq([(await api('login', { biz: 'zzzzzz', pin: '123456' })).code, (await api('me', { biz: 'zzzzzz', token: 'a.b' })).code,
    (await api('changeCredentials', { biz: 'zzzzzz', token: 'a.b', oldPassword: 'x', newLogin: 'grab.login' })).code,
    (await api('deleteBusiness', { biz: 'zzzzzz', token: 'a.b', password: 'x', confirm: 'x' })).code], ['nobiz', 'nobiz', 'nobiz', 'nobiz'], 'вход, me, смена логина и удаление в несуществующей компании — nobiz');
  eq(env.BUSINESS.objects.get('zzzzzz').ctx.tables(), [], 'и хранилища у неё по-прежнему нет');
  eq(env.BUSINESS.objects.get('zzzzzz').ctx.state.log.filter((q) => !/^\s*SELECT/i.test(q)), [], 'в несуществующую компанию ни одной записи');
  ok(!env.REGISTRY.calls.some((c) => c.method === 'claim' || c.method === 'drop'), 'реестр не занимал логин и ничего не удалял');
  // Объект с испорченным toString вместо строки: «неверные данные», а не сбой сервера
  eq((await api('info', { biz: { toString: 'x' } })).code, 'nobiz', 'код компании-объект — nobiz');
  eq(await api('adminLogin', { login: { toString: 'x' }, password: { toString: 'x' } }), { ok: false, error: 'Неверный логин или пароль', code: 'password' }, 'логин-объект — общая ошибка входа');
  eq((await api('register', { businessName: { toString: 1 }, login: 'objuser', password: 'secret123' })).code, 'bad', 'название-объект — bad');
  eq((await api('recover', { login: ['x'], recoveryCode: { toString: 1 }, newPassword: 'secret123' })).code, 'password', 'восстановление с объектами — общая ошибка');

  // Регистрация
  const regCount = () => env.REGISTRY.calls.filter((c) => c.method === 'create').length;
  const rc0 = regCount();
  eq((await api('register', { businessName: 'Кафе', login: 'owner1', password: '123' })).code, 'bad', 'короткий пароль — bad');
  eq((await api('register', { businessName: 'К', login: 'owner1', password: 'secret123' })).code, 'bad', 'короткое название — bad');
  eq((await api('register', { businessName: 'Кафе', login: 'owner1', password: 'secret123', tzOffset: 9999 })).code, 'bad', 'неверный пояс — bad');
  eq(regCount(), rc0, 'ошибки в форме не доходят до реестра');
  const reg = await api('register', { businessName: 'Кафе «Арча»', login: 'Owner1', password: 'secret123', tzOffset: 360, _ip: '1.2.3.4', _biz: 'hack' }, { ip: '198.51.100.7' });
  ok(reg.ok, 'register: кабинет создан', reg);
  const BIZ = reg.data.biz;
  eq(Object.keys(reg.data).sort(), ['adminLogin', 'biz', 'businessName', 'name', 'recoveryCode', 'role', 'token'], 'register: поля ответа по договору');
  eq([reg.data.role, reg.data.adminLogin, reg.data.businessName], ['admin', 'owner1', 'Кафе «Арча»'], 'register: значения');
  ok(BIZ_RE.test(BIZ), 'register: код компании');
  ok(env.REGISTRY.calls.filter((c) => c.method === 'create').every((c) => c.args[1] === '198.51.100.7' || c.args[1] === '203.0.113.1'), 'адрес — из CF-Connecting-IP, а не из _ip');
  ok(env.BUSINESS.calls.every((c) => !c.args.some((a) => a && typeof a === 'object' && Object.keys(a).some((k) => k.charAt(0) === '_'))), 'поля с «_» до объекта компании не доходят');
  eq((await api('register', { businessName: 'Другое', login: 'OWNER1', password: 'secret123' })).error, 'Этот логин уже занят', 'повторный логин — занят');
  eq((await api('register', { businessName: 'Демо', login: 'demo', password: 'secret123' })).code, 'taken', 'demo — занят');

  // Вход админа
  const al = await api('adminLogin', { login: ' OWNER1 ', password: 'secret123' });
  ok(al.ok && al.data.biz === BIZ && al.data.role === 'admin', 'adminLogin: по логину найдена компания, biz в ответе', al);
  const wrongPass = await api('adminLogin', { login: 'owner1', password: 'nope' });
  const wrongLogin = await api('adminLogin', { login: 'nobody-here', password: 'nope' });
  eq(wrongPass, { ok: false, error: 'Неверный логин или пароль', code: 'password' }, 'неверный пароль');
  eq(wrongLogin, wrongPass, 'неизвестный логин — та же ошибка');
  const admin = al.data.token;

  // info: код в любом виде
  const label = BIZ.slice(0, 3).toUpperCase() + '-' + BIZ.slice(3).toUpperCase();
  const info = await api('info', { biz: ' ' + label + ' ' });
  ok(info.ok && info.data.biz === BIZ && info.data.businessName === 'Кафе «Арча»', 'info: код с дефисом и в верхнем регистре, biz в ответе', info);
  eq((await api('нет-такого', { biz: BIZ, token: admin })).error, 'Неизвестное действие', 'неизвестное действие');

  // Сотрудник
  const st = await api('saveStaff', { biz: BIZ, token: admin, staff: { name: 'Бакыт', payType: 'shift', rate: 1500 } });
  ok(st.ok && /^\d{6}$/.test(st.data.pin), 'saveStaff через Worker');
  const wl = await api('login', { biz: label, pin: st.data.pin });
  ok(wl.ok && wl.data.role === 'worker', 'сотрудник вошёл по коду компании и своему коду');
  ok((await api('clockIn', { biz: BIZ, token: wl.data.token })).ok, 'clockIn через Worker');
  eq((await api('me', { biz: 'zzzzzz', token: wl.data.token })).code, 'nobiz', 'токен в чужой компании не работает');
  const ex = await api('exportAll', { biz: BIZ, token: admin });
  ok(ex.ok && ex.data.staff.length === 1 && !JSON.stringify(ex).includes('pinHash'), 'exportAll через Worker');

  // Смена логина
  const other = await api('register', { businessName: 'Соседи', login: 'neighbor', password: 'secret123' }, { ip: '198.51.100.8' });
  ok(other.ok, 'вторая компания');

  // Токены одной компании в другой не работают: секрет подписи у каждой компании свой
  const otherAdmin = other.data.token;
  eq((await api('adminInit', { biz: other.data.biz, token: admin })).code, 'auth', 'токен админа компании A в компании B — auth');
  eq((await api('exportAll', { biz: BIZ, token: otherAdmin })).code, 'auth', 'и наоборот');
  eq((await api('me', { biz: other.data.biz, token: wl.data.token })).code, 'auth', 'токен сотрудника A в компании B — auth');
  eq((await api('deleteBusiness', { biz: other.data.biz, token: admin, password: 'secret123', confirm: 'Соседи' })).code, 'auth', 'удалить чужую компанию своим токеном нельзя');
  ok((await api('info', { biz: other.data.biz })).ok, 'чужая компания цела');

  // Перебор логинов через смену логина: без входа и без верного пароля ответ не выдаёт, занят ли логин
  const claims0 = env.REGISTRY.calls.filter((c) => c.method === 'claim').length;
  eq((await api('changeCredentials', { biz: BIZ, token: 'x.y', oldPassword: 'nope', newLogin: 'neighbor' })).code, 'auth', 'смена логина без входа — auth, а не «занят»');
  eq(await api('changeCredentials', { biz: BIZ, token: admin, oldPassword: 'nope', newLogin: 'neighbor' }), { ok: false, error: 'Текущий пароль неверный', code: 'password' }, 'с неверным текущим паролем — тоже не «занят»');
  eq(env.REGISTRY.calls.filter((c) => c.method === 'claim').length, claims0, 'реестр при этом не трогали');
  const takenTry = await api('changeCredentials', { biz: BIZ, token: admin, oldPassword: 'secret123', newLogin: 'Neighbor' });
  eq(takenTry.code, 'taken', 'чужой логин — занят');
  const wrongOld = await api('changeCredentials', { biz: BIZ, token: admin, oldPassword: 'bad', newLogin: 'boss.new' });
  eq(wrongOld.code, 'password', 'неверный текущий пароль — ошибка ядра');
  eq((await api('adminLogin', { login: 'boss.new', password: 'secret123' })).error, 'Неверный логин или пароль', 'после отказа новый логин не остался занятым');
  const cc = await api('changeCredentials', { biz: BIZ, token: admin, oldPassword: 'secret123', newLogin: ' Boss.New ' });
  ok(cc.ok && cc.data.login === 'boss.new' && cc.data.token, 'changeCredentials: логин сменён', cc);
  eq((await api('adminLogin', { login: 'owner1', password: 'secret123' })).code, 'password', 'старый логин больше не входит');
  const al2 = await api('adminLogin', { login: 'boss.new', password: 'secret123' });
  ok(al2.ok && al2.data.biz === BIZ, 'новый логин входит в ту же компанию');
  ok((await api('register', { businessName: 'Кто-то', login: 'owner1', password: 'secret123' }, { ip: '198.51.100.9' })).ok, 'старый логин освободился');
  const pwOnly = await api('changeCredentials', { biz: BIZ, token: al2.data.token, oldPassword: 'secret123', newPassword: 'secret456' });
  ok(pwOnly.ok, 'смена только пароля — без реестра');
  ok((await api('adminLogin', { login: 'boss.new', password: 'secret456' })).ok, 'вход с новым паролем');
  const admin2 = (await api('adminLogin', { login: 'boss.new', password: 'secret456' })).data.token;

  // Серия неудачных входов с одного адреса: неизвестные логины, неверные пароли и коды восстановления — один счётчик
  const FAIL_IP = '192.0.2.77';
  for (let i = 0; i < 25; i++) await api('adminLogin', { login: 'ghost' + i, password: 'x' }, { ip: FAIL_IP });
  const wrongCodes = [];
  for (let i = 0; i < 4; i++) wrongCodes.push((await api('adminLogin', { login: 'neighbor', password: 'wrong' + i }, { ip: FAIL_IP })).code);
  wrongCodes.push((await api('recover', { login: 'neighbor', recoveryCode: 'AAAA-AAAA-AAAA', newPassword: 'another1' }, { ip: FAIL_IP })).code);
  eq(wrongCodes, ['password', 'password', 'password', 'password', 'password'], 'неверные пароли и код восстановления у существующего логина');
  const blockedIp = await api('adminLogin', { login: 'neighbor', password: 'secret123' }, { ip: FAIL_IP });
  ok(blockedIp.code === 'limit', '30 неудач с адреса — пауза и для верного пароля', blockedIp);
  ok((await api('adminLogin', { login: 'neighbor', password: 'secret123' }, { ip: '192.0.2.78' })).ok, 'с другого адреса владелец входит');

  // Восстановление через Worker
  eq((await api('recover', { login: 'nobody-here', recoveryCode: reg.data.recoveryCode, newPassword: 'another1' })), { ok: false, error: 'Неверный логин или код восстановления', code: 'password' }, 'recover: неизвестный логин — общая ошибка');
  eq((await api('recover', { login: 'boss.new', recoveryCode: 'AAAA-AAAA-AAAA', newPassword: 'another1' })).error, 'Неверный логин или код восстановления', 'recover: неверный код — та же ошибка');
  eq((await api('recover', { login: 'boss.new', recoveryCode: reg.data.recoveryCode, newPassword: '1' })).code, 'bad', 'recover: короткий пароль');
  const rec = await api('recover', { login: 'boss.new', recoveryCode: reg.data.recoveryCode, newPassword: 'another1' });
  ok(rec.ok && rec.data.biz === BIZ && rec.data.role === 'admin' && rec.data.recoveryCode !== reg.data.recoveryCode, 'recover: вход и новый код', rec);
  eq(Object.keys(rec.ok ? rec.data : {}).sort(), ['biz', 'name', 'recoveryCode', 'role', 'token'], 'recover: поля ответа по договору');
  eq((await api('adminInit', { biz: BIZ, token: admin2 })).code, 'auth', 'recover: старые входы сброшены');
  const admin3 = rec.data.token;
  const nrc = await api('newRecoveryCode', { biz: BIZ, token: admin3, password: 'another1' });
  ok(nrc.ok && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(nrc.data.recoveryCode), 'newRecoveryCode через Worker');

  // Удаление кабинета
  eq((await api('deleteBusiness', { biz: BIZ, token: admin3, password: 'another1', confirm: 'Кафе' })).code, 'bad', 'удаление: неточное название');
  eq((await api('deleteBusiness', { biz: BIZ, token: admin3, password: 'another1', confirm: { toString: 1 } })).code, 'bad', 'удаление: название-объект — bad, а не сбой');
  eq((await api('deleteBusiness', { biz: BIZ, token: admin3, password: { toString: 1 }, confirm: 'Кафе «Арча»' })).code, 'password', 'удаление: пароль-объект — неверный пароль');
  eq(await api('deleteBusiness', { biz: BIZ, token: admin3, password: 'another1', confirm: 'Кафе «Арча»' }), { ok: true, data: { ok: true } }, 'удаление: готово');
  eq((await api('info', { biz: BIZ })).code, 'nobiz', 'после удаления — nobiz');
  eq((await api('adminLogin', { login: 'boss.new', password: 'another1' })).error, 'Неверный логин или пароль', 'после удаления логин не входит');
  const again = await api('register', { businessName: 'Заново', login: 'boss.new', password: 'secret123' }, { ip: '198.51.100.10' });
  ok(again.ok && again.data.biz !== BIZ, 'логин свободен, код компании новый');
  eq(normBiz(' K7M-2qd '), 'k7m2qd', 'normBiz');

  // Адрес для лимитов: IPv6 — по сети /64, иначе лимит обходится сменой адреса внутри своей /64
  eq([ipKey('203.0.113.5'), ipKey(''), ipKey(null), ipKey('::ffff:203.0.113.5')], ['203.0.113.5', 'local', 'local', '203.0.113.5'], 'ipKey: IPv4 как есть');
  eq([ipKey('2001:DB8:1:2:aaaa::1'), ipKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'), ipKey('2001:0db8:0001:0002::')], ['2001:db8:1:2::/64', '2001:db8:1:2::/64', '2001:db8:1:2::/64'], 'ipKey: IPv6 — одна сеть /64');
  eq([ipKey('2001:db8::1'), ipKey('::1')], ['2001:db8:0:0::/64', '0:0:0:0::/64'], 'ipKey: сжатая запись');
  ok(ipKey('2001:db8:1:3::1') !== ipKey('2001:db8:1:2::1'), 'ipKey: соседняя /64 — другой адрес');
  for (let i = 0; i < 5; i++) ok((await api('register', { businessName: 'Сеть ' + i, login: 'v6user' + i, password: 'secret123' }, { ip: '2001:db8:77:1:' + (i + 1) + '::9' })).ok, 'регистрация из /64 №' + (i + 1));
  eq((await api('register', { businessName: 'Сеть 6', login: 'v6user6', password: 'secret123' }, { ip: '2001:db8:77:1:ffff::9' })).code, 'limit', '6-я регистрация из той же /64 с другого адреса — limit');

  // Гонки: три регистрации одного логина одновременно — проходит ровно одна
  const race = await Promise.all([1, 2, 3].map((i) => api('register', { businessName: 'Гонка ' + i, login: 'race.login', password: 'secret123' }, { ip: '198.51.100.' + (20 + i) })));
  eq(race.map((x) => (x.ok ? 'ok' : x.code)).sort(), ['ok', 'taken', 'taken'], 'параллельная регистрация одного логина — одна успешная');
  // Две смены логина одной компании одновременно: побеждает одна, второй логин занятым не остаётся
  const racer = race.find((x) => x.ok).data;
  const ccs = await Promise.all(['race.a', 'race.b'].map((l) => api('changeCredentials', { biz: racer.biz, token: racer.token, oldPassword: 'secret123', newLogin: l })));
  eq(ccs.filter((x) => x.ok).length, 1, 'одновременная смена логина — успешна одна');
  const winner = (ccs.find((x) => x.ok) || { data: {} }).data.login;
  const loser = winner === 'race.a' ? 'race.b' : 'race.a';
  ok((await api('adminLogin', { login: winner, password: 'secret123' }, { ip: '198.51.100.30' })).ok, 'логин победителя входит');
  eq((await api('adminLogin', { login: loser, password: 'secret123' }, { ip: '198.51.100.30' })).code, 'password', 'второй новый логин не входит');
  eq((await api('adminLogin', { login: 'race.login', password: 'secret123' }, { ip: '198.51.100.30' })).code, 'password', 'старый логин не входит');
  ok((await api('register', { businessName: 'После гонки', login: loser, password: 'secret123' }, { ip: '198.51.100.31' })).ok, 'второй новый логин свободен');

  // Неверные коды сотрудников с одного адреса по всем компаниям: 20 за 15 минут (в реестре, а не в памяти объекта)
  const pinCo = [];
  for (let i = 0; i < 3; i++) {
    const co = await api('register', { businessName: 'Коды ' + i, login: 'pins.' + i, password: 'secret123' }, { ip: '198.51.100.' + (40 + i) });
    const s = await api('saveStaff', { biz: co.data.biz, token: co.data.token, staff: { name: 'Сотрудник ' + i } });
    pinCo.push({ biz: co.data.biz, pin: s.data.pin });
  }
  const PIN_IP = '192.0.2.90';
  const wrongPin = (co) => (co.pin === '135792' ? '135793' : '135792');
  const pinCodes = [];
  for (let i = 0; i < 10; i++) pinCodes.push((await api('login', { biz: pinCo[0].biz, pin: wrongPin(pinCo[0]) }, { ip: PIN_IP })).code);
  for (let i = 0; i < 10; i++) pinCodes.push((await api('login', { biz: pinCo[1].biz, pin: wrongPin(pinCo[1]) }, { ip: PIN_IP })).code);
  eq(pinCodes, Array(20).fill('pin'), '20 неверных кодов в двух компаниях — «неверный код»');
  const pinLimited = await api('login', { biz: pinCo[2].biz, pin: pinCo[2].pin }, { ip: PIN_IP });
  ok(pinLimited.code === 'limit' && /с этой сети/.test(pinLimited.error), 'дальше с этого адреса — пауза даже в третьей компании с верным кодом', pinLimited);
  ok((await api('login', { biz: pinCo[2].biz, pin: pinCo[2].pin }, { ip: '192.0.2.91' })).ok, 'с другого адреса сотрудник входит');
  ok((await api('adminLogin', { login: 'pins.2', password: 'secret123' }, { ip: PIN_IP })).ok, 'админ с этого адреса входит');

  // Восстановление: 10 неудач в час с адреса — пауза восстановления, вход админа работает
  const REC_IP = '192.0.2.95';
  for (let i = 0; i < 10; i++) await api('recover', { login: 'ghost.rec' + i, recoveryCode: 'AAAA-AAAA-AAAA', newPassword: 'another1' }, { ip: REC_IP });
  eq((await api('recover', { login: 'pins.1', recoveryCode: 'AAAA-AAAA-AAAA', newPassword: 'another1' }, { ip: REC_IP })).code, 'limit', '11-е восстановление с адреса — пауза');
  ok((await api('adminLogin', { login: 'pins.1', password: 'secret123' }, { ip: REC_IP })).ok, 'вход админа с этого адреса работает');

  // Сбой init при регистрации освобождает логин
  const origInit = Business.prototype.init;
  Business.prototype.init = async function () { return { ok: false, error: 'x', code: 'server' }; };
  const origErr = console.error; console.error = () => {};
  const failedReg = await api('register', { businessName: 'Сбой', login: 'crash.user', password: 'secret123' }, { ip: '198.51.100.11' });
  Business.prototype.init = origInit; console.error = origErr;
  eq(failedReg, { ok: false, error: 'Ошибка на сервере. Попробуйте ещё раз.', code: 'server' }, 'сбой init — ошибка сервера');
  ok((await api('register', { businessName: 'Сбой 2', login: 'crash.user', password: 'secret123' }, { ip: '198.51.100.11' })).ok, 'после сбоя логин свободен');

  // Сбой связи с реестром при удалении: Worker пробует ещё раз, логин освобождается
  const flakyCo = await api('register', { businessName: 'Сбой реестра', login: 'flaky.drop', password: 'secret123' }, { ip: '198.51.100.50' });
  const origDrop = Registry.prototype.drop;
  let dropCalls = 0;
  Registry.prototype.drop = function (b) { dropCalls++; if (dropCalls === 1) throw new Error('связь'); return origDrop.call(this, b); };
  console.error = () => {};
  const delFlaky = await api('deleteBusiness', { biz: flakyCo.data.biz, token: flakyCo.data.token, password: 'secret123', confirm: 'Сбой реестра' });
  console.error = origErr; Registry.prototype.drop = origDrop;
  eq([delFlaky.ok, dropCalls], [true, 2], 'удаление при сбое реестра — повтор, ответ «удалено»');
  ok((await api('register', { businessName: 'Снова', login: 'flaky.drop', password: 'secret123' }, { ip: '198.51.100.51' })).ok, 'логин освобождён после повтора');

  // Падение внутри — общий ответ без подробностей
  const origHandle = Business.prototype.handle;
  Business.prototype.handle = async function () { throw new Error('секрет'); };
  console.error = () => {};
  const crash = await send({ action: 'info', biz: again.data.biz });
  Business.prototype.handle = origHandle; console.error = origErr;
  eq([crash.status, crash.data], [200, { ok: false, error: 'Ошибка на сервере. Попробуйте ещё раз.', code: 'server' }], 'исключение — code server без подробностей');
  eq(crash.headers.get('Access-Control-Allow-Origin'), SITE, 'и с CORS, чтобы сайт прочитал ответ');
}

/* ================= 5. Исправления после финального ревью ================= */
{
  // Объекты с крючками вокруг каждого вызова: before — задержать или уронить вызов, after — «ответ потерян»
  // (объект всё выполнил, а до Worker ответ не дошёл)
  const hooks = { before: null, after: null };
  const env = {};
  function hookedNamespace(Cls, label) {
    const objects = new Map();
    const calls = [];
    return {
      objects, calls,
      getByName(name) {
        if (!objects.has(name)) { const ctx = fakeCtx(); objects.set(name, { ctx, obj: new Cls(ctx, env) }); }
        const { obj } = objects.get(name);
        return new Proxy({}, {
          get(_, method) {
            return async (...args) => {
              calls.push({ name, method, args: structuredClone(args) });
              if (hooks.before) await hooks.before(label, name, method, args);
              const r = structuredClone(await obj[method](...structuredClone(args)));
              if (hooks.after) await hooks.after(label, name, method, args, r);
              return r;
            };
          }
        });
      }
    };
  }
  env.REGISTRY = hookedNamespace(Registry, 'REG');
  env.BUSINESS = hookedNamespace(Business, 'BIZ');

  const API = 'https://smena-api.test/api';
  const SITE = 'https://smena-grafik.netlify.app';
  let waits = [];
  const workerCtx = { waitUntil(p) { waits.push(p); } };
  let ipSeq = 0;
  const freshIp = () => { ipSeq++; return '198.51.' + (110 + Math.floor(ipSeq / 250)) + '.' + (ipSeq % 250); };
  const send = async (body, ip) => {
    const res = await worker.fetch(new Request(API, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'CF-Connecting-IP': ip || '203.0.113.200', Origin: SITE },
      body: JSON.stringify(body)
    }), env, workerCtx);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const api = async (action, payload = {}, ip) => JSON.parse((await send(Object.assign({ action }, payload), ip)).text);
  const regDb = () => env.REGISTRY.objects.get('registry').ctx.state.db;
  const loginsOf = (biz) => regDb().prepare('SELECT login FROM logins WHERE biz = ? ORDER BY login').all(biz).map((r) => r.login);
  const limitCount = (key) => { const row = regDb().prepare('SELECT count FROM limits WHERE key = ?').get(key); return row ? Number(row.count) : 0; };
  const coreLogin = (biz) => env.BUSINESS.objects.get(biz).obj.logic.getCore().adminLoginName();
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const rnd = () => Math.random().toString(36).slice(2, 8);
  // Пароль для проверок — случайный на каждый прогон
  const PW = 't' + Buffer.from(rb(9)).toString('base64url');
  const mk = async (tag, businessName) => {
    const login = tag + '.' + rnd();
    const r = await api('register', { businessName: businessName || 'Проверка ' + tag, login, password: PW }, freshIp());
    if (!r.ok) throw new Error('register ' + tag + ': ' + JSON.stringify(r));
    return Object.assign({ login }, r.data);
  };
  const mute = console.error;
  const QUOTA_RES = { ok: false, error: 'Сервис временно перегружен. Попробуйте позже — лимит обновляется в 06:00 по Бишкеку.', code: 'quota' };
  eq(MESSAGES.quota, QUOTA_RES.error, 'текст quota по договору C1');

  // --- economy-2, economy-5, C1: лимит записей кончился — вход закрыт, ответ 'quota' ---
  {
    const co = await mk('quota');
    const st = await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Аня' } });
    const wl = await api('login', { biz: co.biz, pin: st.data.pin }, freshIp());
    const wrongPin = st.data.pin === '135792' ? '135793' : '135792';
    const IPQ = freshIp();
    const logic = env.BUSINESS.objects.get(co.biz).obj.logic;
    console.error = () => {};
    QUOTA.on = true;
    try {
      const wrong = [];
      for (let i = 0; i < 15; i++) wrong.push((await api('adminLogin', { login: co.login, password: 'nope' + i }, IPQ)).code);
      eq([...new Set(wrong)], ['quota'], 'лимит записей: неверные пароли — quota, а не «ошибка сервера»');
      eq(await api('adminLogin', { login: co.login, password: PW }, IPQ), QUOTA_RES, 'и верный пароль — quota: пароль даже не проверялся');
      const pins = [];
      for (let i = 0; i < 15; i++) pins.push((await api('login', { biz: co.biz, pin: wrongPin }, IPQ)).code);
      eq([...new Set(pins)], ['quota'], 'неверные коды сотрудника — quota');
      eq((await api('login', { biz: co.biz, pin: st.data.pin }, IPQ)).code, 'quota', 'настоящий код — тоже quota');
      eq((await api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, IPQ)).code, 'quota', 'восстановление с верным кодом — quota');
      eq((await api('adminLogin', { login: 'nobody.' + co.login, password: 'x' }, IPQ)).code, 'quota', 'неизвестный логин — quota (попытку не посчитать)');
      eq((await api('register', { businessName: 'Новая', login: 'new.' + co.login, password: PW }, freshIp())).code, 'quota', 'регистрация — quota');
      // Объект компании закрывает вход и сам, даже если реестр запись пропустил
      eq(await logic.handle({ action: 'adminLogin', login: co.login, password: PW }, 'x'), QUOTA_RES, 'объект компании: вход админа — quota до проверки пароля');
      eq((await logic.handle({ action: 'login', pin: st.data.pin }, 'x')).code, 'quota', 'объект компании: вход по коду — quota');
      eq((await logic.recover({ login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, 'x')).code, 'quota', 'объект компании: восстановление — quota');
      eq((await logic.precheckAdmin({ token: co.token, oldPassword: PW })).code, 'quota', 'проверка пароля перед сменой логина — quota');
      eq((await api('newRecoveryCode', { biz: co.biz, token: co.token, password: PW })).code, 'quota', 'пароль в кабинете (новый код) — quota');
      eq((await api('resetLoginLocks', { biz: co.biz, token: co.token, password: PW })).code, 'quota', 'сброс блокировки — quota');
      eq((await api('deleteBusiness', { biz: co.biz, token: co.token, password: PW, confirm: 'Проверка quota' })).code, 'quota', 'удаление — quota');
      eq(await api('clockIn', { biz: co.biz, token: wl.data.token }), QUOTA_RES, 'отметка прихода — quota с понятным текстом (economy-5)');
      eq((await api('saveShift', { biz: co.biz, token: co.token, shift: { staffId: st.data.staff.id, date: '2026-11-20', start: '09:00', end: '18:00' } })).code, 'quota', 'запись графика — quota');
      ok((await api('info', { biz: co.biz })).ok, 'чтение работает');
      ok((await api('adminInit', { biz: co.biz, token: co.token })).ok, 'кабинет по старому токену открывается');
      ok((await api('me', { biz: co.biz, token: wl.data.token })).ok, 'сотрудник видит свою страницу');
    } finally { QUOTA.on = false; console.error = mute; }
    eq(limitCount('unk:ip:' + IPQ), 0, 'попытки во время отказа записи не посчитаны (их и не проверяли)');
    ok((await api('adminLogin', { login: co.login, password: PW }, IPQ)).ok, 'лимит снова есть — вход работает');
    const after = [];
    for (let i = 0; i < 11; i++) after.push((await api('adminLogin', { login: co.login, password: 'bad' + i }, freshIp())).code);
    eq(after.slice(-2), ['password', 'throttle'], 'и пауза после 10 неверных паролей снова действует');
    eq([isQuotaError(new Error('SQLITE_FULL: database or disk is full')), isQuotaError(new Error('Exceeded allowed volume of requests in Durable Objects free tier.')), isQuotaError(new Error('Network connection lost.'))], [true, true, false], 'isQuotaError: лимиты и переполнение — да, обрыв связи — нет');
    // Исключение с ошибкой лимита посреди Worker (например, кончились запросы к объектам) — тоже quota
    hooks.before = async (label, name, method) => { if (label === 'BIZ' && method === 'handle') throw new Error('Exceeded allowed requests in Durable Objects free tier.'); };
    console.error = () => {};
    const q = await send({ action: 'info', biz: co.biz });
    console.error = mute; hooks.before = null;
    eq([q.status, JSON.parse(q.text), q.headers.get('Access-Control-Allow-Origin')], [200, QUOTA_RES, SITE], 'исключение лимита в Worker — quota с CORS');
  }

  // --- security-1, C2: снять паузу входа можно только с текущим паролем ---
  {
    const co = await mk('reset');
    const IP1 = freshIp();
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await api('adminLogin', { login: co.login, password: 'bad' + i }, IP1)).code);
    eq(codes.slice(-2), ['password', 'throttle'], '10 неверных паролей — пауза ядра по компании');
    eq(await api('resetLoginLocks', { biz: co.biz, token: co.token }), { ok: false, error: 'Неверный пароль', code: 'password' }, 'сброс без пароля — password');
    eq((await api('resetLoginLocks', { biz: co.biz, token: co.token, password: 'wrong' })).code, 'password', 'сброс с неверным паролем — password');
    eq((await api('resetLoginLocks', { biz: co.biz, token: 'x.y', password: PW })).code, 'auth', 'сброс без входа — auth');
    eq((await api('adminLogin', { login: co.login, password: PW }, freshIp())).code, 'throttle', 'пауза осталась');
    eq(await api('resetLoginLocks', { biz: co.biz, token: co.token, password: PW }), { ok: true, data: { ok: true } }, 'сброс с верным паролем — ответ как у ядра');
    ok((await api('adminLogin', { login: co.login, password: PW }, freshIp())).ok, 'после сброса вход работает');
    eq(limitCount('unk:ip:' + IP1), 11, 'лимит «с этой сети» в реестре сброс не трогает (проходит сам)');
    // Украденный токен без пароля: перебор через сброс упирается в паузу паролей кабинета (10 в час)
    for (let i = 0; i < 10; i++) await api('adminLogin', { login: co.login, password: 'again' + i }, freshIp());
    const resets = [];
    for (let i = 0; i < 10; i++) resets.push((await api('resetLoginLocks', { biz: co.biz, token: co.token, password: 'guess' + i })).code);
    eq(resets, Array(10).fill('password'), '10 неверных паролей при сбросе — password');
    eq((await api('resetLoginLocks', { biz: co.biz, token: co.token, password: PW })).code, 'limit', 'дальше сброс на паузе даже с верным паролем');
    eq((await api('adminLogin', { login: co.login, password: PW }, freshIp())).code, 'throttle', 'пауза входа так и не снята');
  }
  {
    // Сброс снимает паузы кодов сотрудников и восстановления на компанию
    const co = await mk('reset2');
    const st = await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Бек' } });
    const wrongPin = st.data.pin === '135792' ? '135793' : '135792';
    const PIN_IP = freshIp();
    const pins = [];
    for (let i = 0; i < 11; i++) pins.push((await api('login', { biz: co.biz, pin: wrongPin }, PIN_IP)).code);
    eq(pins.slice(-2), ['pin', 'throttle'], '10 неверных кодов — пауза по компании');
    for (let i = 0; i < 5; i++) await api('recover', { login: co.login, recoveryCode: 'AAAA-BBBB-CCCC', newPassword: 'another12' }, freshIp());
    eq((await api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, freshIp())).code, 'limit', '5 неверных кодов восстановления — пауза по компании');
    eq((await api('login', { biz: co.biz, pin: st.data.pin }, freshIp())).code, 'throttle', 'сотрудник пока не входит');
    ok((await api('resetLoginLocks', { biz: co.biz, token: co.token, password: PW })).ok, 'сброс');
    ok((await api('login', { biz: co.biz, pin: st.data.pin }, freshIp())).ok, 'после сброса сотрудник входит');
    eq(limitCount('pin:ip:' + PIN_IP), 11, 'счётчик кодов «с этой сети» в реестре не тронут');
    ok((await api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, freshIp())).ok, 'и восстановление снова работает');
  }

  // --- correctness-1/2/3, security-2: смена логина ни в одном сбое не оставляет владельца без входа ---
  {
    const co = await mk('cc');
    let tok = co.token, pw = PW;
    const claims = () => env.REGISTRY.calls.filter((c) => c.method === 'claim').length;
    const canLogin = async (login, password) => (await api('adminLogin', { login, password }, freshIp())).ok;

    const c0 = claims();
    const longPw = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: 'long.' + co.login, newPassword: 'a'.repeat(129) });
    eq(longPw, { ok: false, error: 'Пароль — не длиннее 128 символов', code: 'bad' }, 'новый логин + пароль длиннее 128 — bad');
    eq(claims(), c0, 'реестр при этом не трогали');
    eq([coreLogin(co.biz), loginsOf(co.biz)], [co.login, [co.login]], 'логин прежний и в ядре, и в реестре');
    ok((await api('adminInit', { biz: co.biz, token: tok })).ok, 'токен не сброшен');
    ok(await canLogin(co.login, pw), 'владелец входит прежним логином');
    ok((await api('register', { businessName: 'Чужой', login: 'long.' + co.login, password: PW }, freshIp())).ok, 'несостоявшийся логин никому не мешает');

    for (const weird of [['arr.' + co.login], true, { toString: 'x' }]) {
      const r = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: weird });
      eq([r.ok, r.code, coreLogin(co.biz), loginsOf(co.biz)], [false, 'bad', co.login, [co.login]], 'newLogin не строкой (' + JSON.stringify(weird) + ') — bad, логин прежний');
    }
    ok(await canLogin(co.login, pw), 'после странных запросов владелец входит');
    const other = await mk('cc.other');
    const pwOnly = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: [other.login], newPassword: pw + 'x' });
    ok(pwOnly.ok && pwOnly.data.login === co.login, 'чужой логин массивом в ядро не попал — сменился только пароль', pwOnly);
    eq(loginsOf(other.biz), [other.login], 'логин второй компании не тронут');
    tok = pwOnly.data.token; pw = pw + 'x';
    ok(await canLogin(co.login, pw), 'вход с новым паролем');
    const c1 = claims();
    eq((await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: 'ab' })).code, 'bad', 'короткий логин — bad');
    eq((await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newPassword: 'short' })).code, 'bad', 'короткий пароль — bad');
    eq(claims(), c1, 'и без похода в реестр');

    // Гонка (correctness-1): A заняла L2 и ждёт у объекта компании, C с тем же L2 успевает целиком
    const L2 = 'race2.' + co.login;
    let releaseA; const gateA = new Promise((r) => { releaseA = r; });
    let heldA = false;
    hooks.before = async (label, name, method, args) => {
      if (label === 'BIZ' && method === 'handle' && args[0] && args[0].action === 'changeCredentials' && !heldA) { heldA = true; await gateA; }
    };
    const A = api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L2 });
    for (let i = 0; !heldA && i < 3000; i++) await tick(); // не ждём вечно: при поломке — ошибка, а не зависание
    ok(heldA, 'A дошла до объекта компании');
    const C = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L2 });
    ok(C.ok && C.data.login === L2, 'C сменила логин', C);
    releaseA();
    const Ar = await A;
    hooks.before = null;
    eq(Ar.code, 'auth', 'A опоздала — auth');
    eq([coreLogin(co.biz), loginsOf(co.biz)], [L2, [L2]], 'гонка: реестр не опустел, у компании логин L2');
    ok(await canLogin(L2, pw), 'гонка: владелец входит новым логином');
    tok = C.data.token;

    // Ответ потерян (correctness-1): ядро сменило логин, а Worker получил исключение
    const L3 = 'lost3.' + co.login;
    let threw = false;
    hooks.after = async (label, name, method, args) => {
      if (label === 'BIZ' && method === 'handle' && args[0] && args[0].action === 'changeCredentials' && !threw) { threw = true; throw new Error('Network connection lost.'); }
    };
    console.error = () => {};
    const lost = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L3 });
    console.error = mute; hooks.after = null;
    eq(lost.code, 'server', 'ответ потерян — ошибка сервера');
    eq(coreLogin(co.biz), L3, 'ядро успело сменить логин');
    ok(loginsOf(co.biz).includes(L3), 'занятый логин не вернули — он за компанией');
    const al3 = await api('adminLogin', { login: L3, password: pw }, freshIp());
    ok(al3.ok, 'ответ потерян: владелец входит новым логином', al3);
    tok = al3.data.token;

    // Лимит записей посреди смены: логин уже записан, пароль — нет. Смена идёт одной транзакцией,
    // поэтому откатывается целиком: прежний логин, прежний пароль и прежний токен работают
    const L4 = 'part4.' + co.login;
    const store = env.BUSINESS.objects.get(co.biz).obj.logic.store;
    const origSet = store.setPrivate;
    let loginWritten = false;
    store.setPrivate = function (k, v) {
      if (k === 'adminLogin') loginWritten = true;
      if (k === 'adminSalt') throw new Error(QUOTA_MESSAGE);
      return origSet.call(this, k, v);
    };
    console.error = () => {};
    const part = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L4, newPassword: pw + 'y' });
    store.setPrivate = origSet; console.error = mute;
    eq(part, QUOTA_RES, 'сбой записи после смены логина — quota');
    ok(loginWritten, 'ядро успело записать новый логин до сбоя');
    eq(coreLogin(co.biz), L3, 'смена откатилась целиком: в ядре прежний логин (и кеш хранилища не врёт)');
    eq(env.BUSINESS.objects.get(co.biz).ctx.state.db.prepare("SELECT value FROM priv WHERE key = 'adminLogin'").get().value, L3, 'и в базе прежний логин');
    ok((await api('adminInit', { biz: co.biz, token: tok })).ok, 'прежний токен действует (версия админа не выросла)');
    ok(loginsOf(co.biz).includes(L4), 'занятый L4 остался за компанией (исход неизвестен Worker — лишний логин безвреден)');
    eq((await api('adminLogin', { login: L4, password: pw }, freshIp())).code, 'password', 'L4 в компанию не пускает: в ядре другой логин');
    ok(await canLogin(L3, pw), 'после сбоя владелец входит прежним логином и паролем');
    // Отказ ядра тоже откатывается, а ответ прежний
    const bizLogic = env.BUSINESS.objects.get(co.biz).obj.logic;
    eq(await bizLogic.handle({ action: 'changeCredentials', token: tok, oldPassword: pw, newLogin: L3 }, 'x'), { ok: false, error: 'Укажите новый логин или новый пароль', code: 'bad' }, 'отказ ядра внутри транзакции — тот же ответ');
    ok((await api('adminInit', { biz: co.biz, token: tok })).ok, 'и токен после отказа действует');

    // Обычный отказ после claim (токен устарел из-за параллельной смены пароля) — занятый логин свободен
    const L5 = 'free5.' + co.login;
    let releaseB; const gateB = new Promise((r) => { releaseB = r; });
    let heldB = false;
    hooks.before = async (label, name, method, args) => {
      if (label === 'BIZ' && method === 'handle' && args[0] && args[0].newLogin === L5 && !heldB) { heldB = true; await gateB; }
    };
    const B = api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L5 });
    for (let i = 0; !heldB && i < 3000; i++) await tick();
    ok(heldB, 'смена логина L5 дошла до объекта компании');
    const pw5 = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newPassword: pw + 'z' });
    ok(pw5.ok, 'параллельная смена пароля', pw5);
    releaseB();
    const Br = await B;
    hooks.before = null;
    eq(Br.code, 'auth', 'смена логина с устаревшим токеном — auth');
    ok(!loginsOf(co.biz).includes(L5), 'занятый логин вернули');
    tok = pw5.data.token; pw = pw + 'z';
    ok(await canLogin(L3, pw), 'владелец входит');
    ok((await api('register', { businessName: 'Сосед', login: L5, password: PW }, freshIp())).ok, 'L5 свободен для других');

    // Следующая удачная смена убирает лишние логины компании
    const L6 = 'final6.' + co.login;
    const fin = await api('changeCredentials', { biz: co.biz, token: tok, oldPassword: pw, newLogin: L6 });
    ok(fin.ok, 'удачная смена', fin);
    eq(loginsOf(co.biz), [L6], 'у компании остался один логин');
    ok(await canLogin(L6, pw), 'и он входит');
  }
  {
    // unclaim не удаляет последний логин компании
    const r = new RegistryLogic(fakeCtx(), {}, {});
    const a = r.create('solo.login', '1.2.3.4');
    r.unclaim('solo.login', a.biz);
    eq(r.resolve('solo.login', '1.2.3.5').biz, a.biz, 'unclaim не удаляет последний логин компании');
    r.claim('solo.two', a.biz);
    r.unclaim('solo.two', a.biz);
    eq(r.resolve('solo.two', '1.2.3.5').code, 'unknown', 'лишний логин unclaim освобождает');
  }

  // --- security-4: параллельные попытки не обходят лимит адреса ---
  {
    const cos = [];
    for (let i = 0; i < 8; i++) cos.push(await mk('burst' + i));
    const BIP = freshIp();
    const res = await Promise.all(Array.from({ length: 80 }, (_, i) => api('adminLogin', { login: cos[i % 8].login, password: 'nope' + i }, BIP)));
    const tally = {};
    res.forEach((x) => { tally[x.code] = (tally[x.code] || 0) + 1; });
    ok((tally.password || 0) + (tally.throttle || 0) <= 30 && tally.limit >= 50, '80 параллельных неверных паролей с адреса — проверено не больше 30', tally);
    const GIP = freshIp();
    let goods = 0;
    for (let i = 0; i < 40; i++) if ((await api('adminLogin', { login: cos[i % 8].login, password: PW }, GIP)).ok) goods++;
    eq(goods, 40, '40 удачных входов подряд с одного адреса — все проходят (попытки возвращаются)');
    eq(limitCount('unk:ip:' + GIP), 0, 'после удачных входов счётчик адреса пуст');
    const pinCos = [];
    for (let i = 0; i < 4; i++) {
      const c = cos[i];
      const s = await api('saveStaff', { biz: c.biz, token: c.token, staff: { name: 'Сотрудник ' + i } });
      pinCos.push({ biz: c.biz, pin: s.data.pin });
    }
    const PIP = freshIp();
    const pinRes = await Promise.all(Array.from({ length: 40 }, (_, i) => {
      const c = pinCos[i % 4];
      return api('login', { biz: c.biz, pin: c.pin === '135792' ? '135793' : '135792' }, PIP);
    }));
    const pt = {};
    pinRes.forEach((x) => { pt[x.code] = (pt[x.code] || 0) + 1; });
    ok((pt.pin || 0) + (pt.throttle || 0) <= 20 && pt.limit >= 20, '40 параллельных неверных кодов с адреса — проверено не больше 20', pt);
    const SIP = freshIp();
    let pinGoods = 0;
    for (let i = 0; i < 25; i++) if ((await api('login', { biz: pinCos[i % 4].biz, pin: pinCos[i % 4].pin }, SIP)).ok) pinGoods++;
    eq(pinGoods, 25, '25 удачных входов сотрудников с одного адреса — лимит не мешает');
  }

  // --- security-5: одна сеть IPv6 /48 не выбирает общий лимит регистраций ---
  {
    const res = [];
    for (let i = 0; i < 18; i++) {
      const r = await api('register', { businessName: 'Сеть ' + i, login: 'p48.' + i + '.' + rnd(), password: PW }, '2001:db8:4800:' + (i + 1).toString(16) + '::7');
      res.push(r.ok ? 'ok' : r.code);
    }
    eq([res.filter((x) => x === 'ok').length, res.slice(15)], [15, ['limit', 'limit', 'limit']], 'из одной /48 — не больше 15 регистраций в сутки, потом limit');
    ok((await api('register', { businessName: 'Соседняя сеть', login: 'p48.next.' + rnd(), password: PW }, '2001:db8:4801:1::7')).ok, 'соседняя /48 регистрирует');
    eq([p48Of(ipKey('2001:DB8:4800:a::1')), p48Of('203.0.113.5'), p48Of('local')], ['2001:db8:4800', '', ''], 'p48Of: сеть /48 только у IPv6');
  }

  // --- security-6: «логин занят» — не бесплатная проверка логинов ---
  {
    const owner = await mk('taken');
    const TIP = freshIp();
    const answers = [];
    for (let i = 0; i < 20; i++) answers.push((await api('register', { businessName: 'Дубль', login: owner.login, password: PW }, TIP)).code);
    eq(answers, Array(20).fill('taken'), '20 ответов «занят» с адреса');
    eq(await api('register', { businessName: 'Дубль', login: owner.login, password: PW }, TIP), { ok: false, error: 'Слишком много попыток регистрации, попробуйте завтра', code: 'limit' }, '21-я проверка с адреса — limit');
    eq((await api('register', { businessName: 'Новый', login: 'fresh.' + owner.login, password: PW }, TIP)).code, 'limit', 'с этого адреса до завтра закрыто');
    eq((await api('register', { businessName: 'Дубль', login: owner.login, password: PW }, freshIp())).code, 'taken', 'другой адрес видит «занят»');
  }

  // --- correctness-5: брошенные логины освобождаются, многошаговые действия доделываются ---
  {
    const realNow = Date.now;
    let shift = 0;
    Date.now = () => realNow() + shift;
    console.error = () => {};
    try {
      // (а) удаление: данные стёрты, а ответ до Worker не дошёл — логин остался за пустой компанией
      const co = await mk('orphan');
      let threw = false;
      hooks.after = async (label, name, method, args) => {
        if (label === 'BIZ' && method === 'handle' && args[0] && args[0].action === 'deleteBusiness' && !threw) { threw = true; throw new Error('Network connection lost.'); }
      };
      const del = await api('deleteBusiness', { biz: co.biz, token: co.token, password: PW, confirm: 'Проверка orphan' });
      hooks.after = null;
      eq(del.code, 'server', 'ответ удаления потерян');
      eq(loginsOf(co.biz), [co.login], 'логин пока за удалённой компанией');
      eq((await api('adminLogin', { login: co.login, password: PW }, freshIp())).code, 'password', 'вход — общая ошибка');
      eq(loginsOf(co.biz), [co.login], 'моложе 10 минут логин не трогаем (вдруг регистрация ещё идёт)');
      shift += ORPHAN_GRACE_MS + 60000;
      eq((await api('adminLogin', { login: co.login, password: PW }, freshIp())).code, 'password', 'через 10 минут вход — та же общая ошибка');
      eq(loginsOf(co.biz), [], 'а логин пустой компании освобождён');
      ok((await api('register', { businessName: 'Снова', login: co.login, password: PW }, freshIp())).ok, 'логин снова можно занять');

      // (б) регистрация оборвалась между реестром и объектом компании, освободить логин не вышло
      const lostLogin = 'lost.reg.' + rnd();
      hooks.before = async (label, name, method) => {
        if (label === 'BIZ' && method === 'init') throw new Error('The script will never generate a response.');
        if (label === 'REG' && method === 'drop') throw new Error('Network connection lost.');
      };
      const r1 = await api('register', { businessName: 'Оборвалась', login: lostLogin, password: PW }, freshIp());
      hooks.before = null;
      eq(r1.code, 'server', 'регистрация оборвалась');
      eq((await api('register', { businessName: 'Ещё раз', login: lostLogin, password: PW }, freshIp())).code, 'taken', 'сразу — логин ещё занят');
      shift += ORPHAN_GRACE_MS + 60000;
      const r2 = await api('register', { businessName: 'Ещё раз', login: lostLogin, password: PW }, freshIp());
      ok(r2.ok, 'через 10 минут регистрация освобождает брошенный логин и проходит', r2);
      ok((await api('adminLogin', { login: lostLogin, password: PW }, freshIp())).ok, 'новая компания входит');
      shift += ORPHAN_GRACE_MS + 60000;
      eq((await api('register', { businessName: 'Дубль', login: lostLogin, password: PW }, freshIp())).code, 'taken', 'логин живой компании остаётся занятым и через 10 минут');
      ok((await api('adminLogin', { login: lostLogin, password: PW }, freshIp())).ok, 'и входит');

      // (в) то же через восстановление пароля
      const co3 = await mk('orphan3');
      threw = false;
      hooks.after = async (label, name, method, args) => {
        if (label === 'BIZ' && method === 'handle' && args[0] && args[0].action === 'deleteBusiness' && !threw) { threw = true; throw new Error('Network connection lost.'); }
      };
      await api('deleteBusiness', { biz: co3.biz, token: co3.token, password: PW, confirm: 'Проверка orphan3' });
      hooks.after = null;
      shift += ORPHAN_GRACE_MS + 60000;
      eq((await api('recover', { login: co3.login, recoveryCode: co3.recoveryCode, newPassword: 'another12' }, freshIp())).code, 'password', 'восстановление в пустой компании — общая ошибка');
      eq(loginsOf(co3.biz), [], 'и логин освобождён');
    } finally {
      Date.now = realNow; hooks.before = null; hooks.after = null; console.error = mute;
    }

    // Регистрация и удаление доделываются через waitUntil, даже если человек закрыл страницу
    waits = [];
    const co4 = await mk('wait');
    eq(waits.length, 1, 'регистрация — через waitUntil');
    waits = [];
    ok((await api('deleteBusiness', { biz: co4.biz, token: co4.token, password: PW, confirm: 'Проверка wait' })).ok, 'удаление');
    eq(waits.length, 1, 'удаление с освобождением логина — через waitUntil');
    eq(loginsOf(co4.biz), [], 'логин освобождён');
  }
  {
    // Удаление в объекте компании не прошло — компания не выглядит удалённой (Worker не освободит логин)
    const ctxD = fakeCtx();
    const b = new BusinessLogic(ctxD, {}, { randomBytes: rb });
    const reg = await b.init({ businessName: 'Сбой удаления', login: 'del.fail', password: PW });
    ctxD.storage.deleteAll = async () => { throw new Error('сбой хранилища'); };
    console.error = () => {};
    const r = await b.handle({ action: 'deleteBusiness', token: reg.data.token, password: PW, confirm: 'Сбой удаления' }, 'x');
    console.error = mute;
    eq(r.code, 'server', 'удаление не прошло — ошибка');
    ok((await b.handle({ action: 'info' }, 'x')).ok, 'компания на месте, а не «не найдена»');
    ok((await b.handle({ action: 'adminInit', token: reg.data.token }, 'x')).ok, 'и кабинет открывается');
  }

  // --- economy-3: строки из кеша заморожены, все действия ядра работают (ядро их не меняет) ---
  {
    let now = Date.UTC(2026, 10, 13, 4, 0);
    const b = new BusinessLogic(fakeCtx(), {}, { now: () => now, randomBytes: rb });
    const reg = await b.init({ businessName: 'Заморозка', login: 'freeze.owner', password: PW });
    const token = reg.data.token;
    const must = async (action, p = {}) => { const r = await b.handle(Object.assign({ action }, p), 'x'); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
    const s1 = await must('saveStaff', { token, staff: { name: 'Аня', payType: 'hour', rate: 200 } });
    const s2 = await must('saveStaff', { token, staff: { name: 'Бек', payType: 'month', rate: 30000 } });
    const sh = await must('saveShift', { token, shift: { staffId: s1.staff.id, date: '2026-11-10', start: '09:00', end: '18:00', breakMin: 60 } });
    const rows = b.store.all('shifts');
    ok(Object.isFrozen(rows) && rows.length === 1 && rows.every((r) => Object.isFrozen(r)), 'all() отдаёт замороженный массив замороженных строк');
    ok(b.store.all('shifts') === rows, 'без записи — тот же массив (история не копируется на каждый вызов)');
    ok(!('_q' in rows[0]), 'служебного _q в строках нет');
    let failedAction = null;
    try {
      await must('saveShift', { token, shift: { id: sh.shift.id, staffId: s1.staff.id, date: '2026-11-11', start: '10:00', end: '19:00', breakMin: 30 } });
      ok(b.store.all('shifts') !== rows && b.store.all('shifts')[0].date === '2026-11-11', 'после записи — новый массив с новыми данными');
      await must('saveShift', { token, shift: { staffId: s2.staff.id, date: '2026-11-13', start: '09:00', end: '18:00', breakMin: 60 } });
      await must('copyWeek', { token, from: '2026-11-09', to: '2026-11-16' });
      await must('copyWeek', { token, from: '2026-11-09', to: '2026-11-16', replace: true });
      const wl = await must('login', { pin: s1.pin });
      await must('clockIn', { token: wl.token });
      now += 8 * 3600000;
      await must('me', { token: wl.token });
      await must('clockOut', { token: wl.token });
      await must('myMonth', { token: wl.token, month: '2026-11' });
      const en = await must('saveEntry', { token, entry: { staffId: s2.staff.id, date: '2026-11-12', inTime: '09:00', outTime: '18:00' } });
      await must('saveEntry', { token, entry: { id: en.entry.id, staffId: s2.staff.id, date: '2026-11-12', inTime: '09:30', outTime: '18:00' } });
      const adj = await must('saveAdjustment', { token, adjustment: { staffId: s1.staff.id, date: '2026-11-12', type: 'bonus', amount: 500 } });
      await must('saveAdjustment', { token, adjustment: { id: adj.adjustment.id, staffId: s1.staff.id, date: '2026-11-12', type: 'fine', amount: 100 } });
      await must('payOut', { token, staffId: s1.staff.id, from: '2026-11-01', to: '2026-11-30', amount: 1000 });
      await must('dashboard', { token });
      await must('range', { token, from: '2026-11-01', to: '2026-11-30' });
      await must('payroll', { token, from: '2026-11-01', to: '2026-11-30' });
      await must('adminInit', { token });
      await must('saveSettings', { token, settings: { lateGrace: 7, payPeriod: 'half', workerSeesMoney: '0' } });
      await must('myMonth', { token: wl.token, month: '2026-11' });
      await must('me', { token: wl.token });
      await must('payroll', { token, from: '2026-11-01', to: '2026-11-15' });
      await must('resetPin', { token, id: s2.staff.id });
      await must('archiveStaff', { token, id: s2.staff.id, active: false });
      await must('archiveStaff', { token, id: s2.staff.id, active: true });
      await must('saveStaff', { token, staff: { id: s1.staff.id, name: 'Аня Б.', payType: 'shift', rate: 1500 } });
      await must('dashboard', { token });
      await must('deleteEntry', { token, id: en.entry.id });
      await must('deleteAdjustment', { token, id: adj.adjustment.id });
      await must('deleteShift', { token, id: sh.shift.id });
      const exRes = await b.handle({ action: 'exportAll', token }, 'x');
      ok(exRes.ok && JSON.parse(exRes.json).staff.length === 2, 'выгрузка на замороженных строках');
    } catch (e) { failedAction = e.message; }
    eq(failedAction, null, 'все действия ядра проходят на замороженных строках');
    let threw = false;
    try { b.store.all('staff')[0].name = 'x'; } catch (e) { threw = true; }
    ok(threw && b.store.all('staff')[0].name === 'Аня Б.', 'попытка изменить строку из кеша — ошибка, кеш цел');
  }

  // --- economy-4: выгрузка — готовая строка из объекта компании, формат ответа прежний ---
  {
    const co = await mk('export');
    await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Аня' } });
    const exw = await send({ action: 'exportAll', biz: co.biz, token: co.token });
    ok(exw.text.startsWith('{"ok":true,"data":{'), 'выгрузка: тело собрано из готовой строки', exw.text.slice(0, 40));
    const parsed = JSON.parse(exw.text);
    ok(parsed.ok && parsed.data.businessName === 'Проверка export' && parsed.data.staff.length === 1 && !exw.text.includes('pinHash') && !exw.text.includes('"_q"'), 'выгрузка: данные на месте, без хешей и служебных полей');
    eq([exw.status, exw.headers.get('Content-Type'), exw.headers.get('Access-Control-Allow-Origin'), exw.headers.get('Cache-Control')], [200, 'application/json; charset=utf-8', SITE, 'no-store'], 'выгрузка: заголовки как у остальных ответов');
    eq((await api('exportAll', { biz: co.biz, token: 'x.y' })).code, 'auth', 'выгрузка без входа — auth');
  }

  // --- ux-5, C3: название при удалении — без учёта кавычек, регистра и лишних пробелов ---
  {
    eq([normBusinessName('  Кофейня  «Тест» '), normBusinessName('КОФЕЙНЯ “ТЕСТ”'), normBusinessName("кофейня 'тест'"), normBusinessName('Кофейня „Тест‟')], Array(4).fill('кофейня "тест"'), 'normBusinessName: кавычки, регистр, пробелы');
    const co = await mk('quotes', 'Кофейня «Тест»');
    eq((await api('deleteBusiness', { biz: co.biz, token: co.token, password: PW, confirm: 'Кофейня Тест' })).code, 'bad', 'без кавычек — неточно');
    eq((await api('deleteBusiness', { biz: co.biz, token: co.token, password: PW, confirm: '"' })).code, 'bad', 'одни кавычки — неточно');
    eq(await api('deleteBusiness', { biz: co.biz, token: co.token, password: PW, confirm: '  кофейня   "ТЕСТ" ' }), { ok: true, data: { ok: true } }, 'прямые кавычки и другой регистр — удалено');
    eq(loginsOf(co.biz), [], 'логин освобождён');
  }

  // --- ux-9, C4: код восстановления в русской раскладке ---
  {
    eq([normRecovery('нкмр-7ате-х3с2'), normRecovery('ВЕУО ёё'), normRecovery('abcd-efgh-jkmn')], ['HKMP7ATEX3C2', 'BEYOEE', 'ABCDEFGHJKMN'], 'normRecovery: похожая кириллица → латиница');
    const co = await mk('cyr');
    const TWINS = { A: 'а', B: 'в', C: 'с', E: 'е', H: 'н', K: 'к', M: 'м', P: 'р', T: 'т', X: 'х', Y: 'у' };
    const cyr = co.recoveryCode.replace(/[ABCEHKMPTXY]/g, (ch) => TWINS[ch]);
    const rec = await api('recover', { login: co.login, recoveryCode: cyr, newPassword: 'another12' }, freshIp());
    ok(rec.ok, 'восстановление кодом, набранным частично кириллицей (' + cyr + ')', rec);
  }

  /* ----- Доработки после проверки исправлений (раунд 2) ----- */
  const canLogin2 = async (login, password) => (await api('adminLogin', { login, password }, freshIp())).ok;

  // --- security-6: «логин занят» через смену логина в своём кабинете — тот же суточный лимит ---
  {
    const co = await mk('orc');
    const other = await mk('orx');
    const IPO = freshIp();
    const LIMIT_RES = { ok: false, error: MESSAGES.regCheckLimit, code: 'limit' };
    const cc = (biz, token, newLogin, ip) => api('changeCredentials', { biz, token, oldPassword: PW, newLogin }, ip);
    const codes = [];
    for (let i = 0; i < LIMITS.regTakenIp.max; i++) codes.push((await cc(co.biz, co.token, i % 2 ? other.login : 'admin', IPO)).code);
    eq([...new Set(codes)], ['taken'], 'смена логина: 20 ответов «занят» (чужой логин и служебный)');
    eq([limitCount('regchk:ip:' + IPO), limitCount('regchk:biz:' + co.biz)], [20, 20], 'каждый «занят» посчитан на адрес и на компанию');
    eq(await cc(co.biz, co.token, other.login, IPO), LIMIT_RES, '21-я проверка занятого логина — limit');
    eq(await cc(co.biz, co.token, 'free.' + co.login, IPO), LIMIT_RES, 'и свободный логин — limit: ответ больше не выдаёт, свободен ли логин');
    eq(loginsOf(co.biz), [co.login], 'логин компании не сменился, лишних в реестре нет');
    ok(await canLogin2(co.login, PW), 'свой кабинет по-прежнему открывается');
    eq((await api('register', { businessName: 'Проба', login: other.login, password: PW }, IPO)).code, 'limit', 'регистрация с того же адреса — limit: счётчик общий');
    eq((await cc(co.biz, co.token, other.login, freshIp())).code, 'limit', 'та же компания с другого адреса — limit (счётчик компании)');
    const third = await mk('orz');
    eq((await cc(third.biz, third.token, other.login, freshIp())).code, 'taken', 'другая компания с другого адреса — обычный «занят»');
    eq((await cc(third.biz, third.token, third.login, freshIp())).code, 'bad', 'свой же логин — не «занят» (ядро: нечего менять)');
    eq(limitCount('regchk:biz:' + third.biz), 1, 'свой логин в счётчик не попал');
    const regLogic = env.REGISTRY.objects.get('registry').obj.logic;
    const IPQ = freshIp();
    QUOTA.on = true; console.error = () => {};
    try {
      eq(regLogic.claim(other.login, third.biz, IPQ), QUOTA_RES, 'claim при исчерпанном лимите записей — quota (попытку не посчитать — ответа нет)');
    } finally { QUOTA.on = false; console.error = mute; }
  }

  // --- C1: проба записи перед входом не прошла по любой причине — 'quota', вход закрыт ---
  {
    const co = await mk('probe');
    const st = await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Аня' } });
    const logic = env.BUSINESS.objects.get(co.biz).obj.logic;
    const store = logic.store;
    const origSet = store.setPrivate;
    store.setPrivate = function (k, v) {
      if (k === 'authProbe') throw new Error('SqliteError: disk I/O error');
      return origSet.call(this, k, v);
    };
    console.error = () => {};
    try {
      eq(await logic.handle({ action: 'adminLogin', login: co.login, password: PW }, 'x'), QUOTA_RES, 'проба не записалась (не лимит) — верный пароль: quota');
      eq(await logic.handle({ action: 'adminLogin', login: co.login, password: 'nope' }, 'x'), QUOTA_RES, 'и неверный — quota: ответ одинаковый');
      eq((await logic.handle({ action: 'login', pin: st.data.pin }, 'x')).code, 'quota', 'вход по коду — quota');
      eq((await logic.recover({ login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, 'x')).code, 'quota', 'восстановление — quota');
      eq((await logic.handle({ action: 'resetLoginLocks', token: co.token, password: PW }, 'x')).code, 'quota', 'сброс паузы — quota');
    } finally { store.setPrivate = origSet; console.error = mute; }
    ok(await canLogin2(co.login, PW), 'запись снова работает — вход открыт');
    // Реестр: попытку входа не записать по любой причине — тоже quota
    const regSql = env.REGISTRY.objects.get('registry').ctx.storage.sql;
    const origExec = regSql.exec;
    regSql.exec = function (q, ...b) {
      if (/^\s*INSERT INTO limits/i.test(q)) throw new Error('Network connection lost.');
      return origExec.call(this, q, ...b);
    };
    console.error = () => {};
    try {
      eq(await api('adminLogin', { login: co.login, password: PW }, freshIp()), QUOTA_RES, 'реестр не записал попытку входа админа — quota');
      eq(await api('login', { biz: co.biz, pin: st.data.pin }, freshIp()), QUOTA_RES, 'реестр не записал попытку входа по коду — quota');
      eq(await api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'another12' }, freshIp()), QUOTA_RES, 'реестр не записал попытку восстановления — quota');
    } finally { regSql.exec = origExec; console.error = mute; }
    ok(await canLogin2(co.login, PW), 'и пароль не сменился');
  }

  // --- recover и newRecoveryCode: сбой записи посередине откатывает всё ---
  {
    const co = await mk('atom');
    const ent = () => env.BUSINESS.objects.get(co.biz);
    const privSnap = () => Object.fromEntries(ent().ctx.state.db.prepare("SELECT key, value FROM priv WHERE key <> 'authProbe' AND key NOT LIKE 'fails_%' ORDER BY key").all().map((r) => [r.key, r.value]));
    const failingOn = async (key, fn) => {
      const store = ent().obj.logic.store;
      const orig = store.setPrivate;
      store.setPrivate = function (k, v) {
        if (k === key) throw new Error(QUOTA_MESSAGE);
        return orig.call(this, k, v);
      };
      console.error = () => {};
      try { return await fn(); } finally { store.setPrivate = orig; console.error = mute; }
    };
    for (const key of ['recoverySalt', 'recoveryHash']) {
      const before = privSnap();
      const r = await failingOn(key, () => api('newRecoveryCode', { biz: co.biz, token: co.token, password: PW }));
      eq(r, QUOTA_RES, 'новый код восстановления, сбой на ' + key + ' — quota');
      eq(privSnap(), before, 'новый код, сбой на ' + key + ': в базе ничего не изменилось (старый код жив)');
      eq(ent().obj.logic.store.getPrivate('recoverySalt'), before.recoverySalt, 'новый код, сбой на ' + key + ': кеш хранилища не врёт');
    }
    for (const key of ['adminSalt', 'adminHash', 'adminVersion', 'recoverySalt', 'recoveryHash']) {
      const before = privSnap();
      const r = await failingOn(key, () => api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'fresh-' + key }, freshIp()));
      eq(r, QUOTA_RES, 'восстановление, сбой на ' + key + ' — quota');
      eq(privSnap(), before, 'восстановление, сбой на ' + key + ': пароль, версия и код прежние');
      eq(ent().obj.logic.store.getPrivate('adminHash'), before.adminHash, 'восстановление, сбой на ' + key + ': кеш хранилища не врёт');
      ok((await api('adminInit', { biz: co.biz, token: co.token })).ok, 'восстановление, сбой на ' + key + ': прежний токен действует');
    }
    ok(await canLogin2(co.login, PW), 'после сбоев входит прежний пароль');
    ok(!(await canLogin2(co.login, 'fresh-recoveryHash')), 'новый пароль из сорванного восстановления не действует');
    const done = await api('recover', { login: co.login, recoveryCode: co.recoveryCode, newPassword: 'fresh-final' }, freshIp());
    ok(done.ok && /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(done.data.recoveryCode), 'прежний код восстановления по-прежнему работает', done);
    eq((await api('adminInit', { biz: co.biz, token: co.token })).code, 'auth', 'после настоящего восстановления старый токен не действует');
    ok(await canLogin2(co.login, 'fresh-final'), 'и входит новый пароль');
  }

  // --- correctness-5: регистрация сорвалась посередине — компании без пароля нет, логин освобождается ---
  {
    const params = { businessName: 'Половинка', login: 'half.' + rnd(), password: PW, tzOffset: 360 };
    const failingCtx = (re, nth) => {
      const ctx = fakeCtx();
      const origExec = ctx.storage.sql.exec;
      let n = 0;
      ctx.storage.sql.exec = function (q, ...b) {
        if (re.test(q) && ++n === nth) throw new Error(QUOTA_MESSAGE);
        return origExec.call(this, q, ...b);
      };
      ctx.storage.deleteAll = async () => { throw new Error(QUOTA_MESSAGE); }; // и уборка не проходит
      return ctx;
    };
    console.error = () => {};
    for (const [re, nth, label] of [[/^\s*INSERT INTO priv/i, 3, '3-я запись priv'], [/^\s*INSERT INTO chunks/i, 1, 'запись настроек'], [/^\s*INSERT INTO priv/i, 7, 'запись кода восстановления']]) {
      const ctx = failingCtx(re, nth);
      const r = await new BusinessLogic(ctx, {}, { randomBytes: rb }).init(params);
      eq(r, QUOTA_RES, 'init: сбой (' + label + ') — quota');
      eq(ctx.tables(), [], 'init: сбой (' + label + ') — транзакция откатила всё, даже таблиц нет');
      eq(new BusinessLogic(ctx, {}).exists(), { ok: true, exists: false }, 'init: сбой (' + label + ') — после засыпания объекта компании нет');
    }
    console.error = mute;
    const good = fakeCtx();
    ok((await new BusinessLogic(good, {}, { randomBytes: rb }).init(params)).ok, 'init без сбоев — кабинет создан');
    const cold = new BusinessLogic(good, {}, { randomBytes: rb });
    eq(cold.exists(), { ok: true, exists: true }, 'и после засыпания он есть');
    ok((await cold.handle({ action: 'adminLogin', login: params.login, password: PW }, 'x')).ok, 'и вход работает');
    // Таблица priv без пароля (так выглядела бы недоделанная регистрация) — не компания
    const half = fakeCtx();
    createTables(half.storage.sql);
    half.storage.sql.exec("INSERT INTO priv (key, value) VALUES ('adminLogin', ?)", params.login);
    const hl = new BusinessLogic(half, {});
    eq(hl.exists(), { ok: true, exists: false }, 'priv без пароля админа — компании нет');
    eq((await hl.handle({ action: 'adminLogin', login: params.login, password: PW }, 'x')).code, 'nobiz', 'вход — nobiz, а не «запустите setup в Apps Script»');

    // Через Worker: init сорвался, уборка и освобождение логина в реестре тоже не прошли
    const login = 'orph.' + rnd();
    let n = 0;
    hooks.before = async (label, name, method) => {
      if (label === 'BIZ' && method === 'init') {
        const c = env.BUSINESS.objects.get(name).ctx;
        const origExec = c.storage.sql.exec;
        c.storage.sql.exec = function (q, ...b) {
          if (/^\s*INSERT INTO priv/i.test(q) && ++n === 3) throw new Error(QUOTA_MESSAGE);
          return origExec.call(this, q, ...b);
        };
        c.storage.deleteAll = async () => { throw new Error(QUOTA_MESSAGE); };
      }
      if (label === 'REG' && method === 'drop') throw new Error(QUOTA_MESSAGE);
    };
    console.error = () => {};
    const r1 = await api('register', { businessName: 'Сирота', login, password: PW }, freshIp());
    hooks.before = null; console.error = mute;
    eq(r1, QUOTA_RES, 'регистрация сорвалась посреди записи — quota');
    const orphan = regDb().prepare('SELECT biz FROM logins WHERE login = ?').get(login);
    ok(!!orphan, 'логин остался за компанией без данных (освободить не удалось)');
    eq(env.BUSINESS.objects.get(orphan.biz).ctx.tables(), [], 'у компании нет ни одной таблицы');
    // Объект засыпает, проходят сутки
    const oe = env.BUSINESS.objects.get(orphan.biz);
    oe.obj = new Business(oe.ctx, env);
    regDb().prepare('UPDATE businesses SET createdAt = createdAt - 86400000 WHERE biz = ?').run(orphan.biz);
    console.error = () => {};
    const late = await api('adminLogin', { login, password: PW }, freshIp());
    console.error = mute;
    eq(late.code, 'password', 'через сутки вход — обычный «неверный логин или пароль», не setup');
    eq(loginsOf(orphan.biz), [], 'и логин брошенной компании освобождён');
    const r2 = await api('register', { businessName: 'Сирота', login, password: PW }, freshIp());
    ok(r2.ok && r2.data.biz !== orphan.biz, 'тот же логин снова регистрируется (новый код компании)', r2);
  }

  // --- specs/003: пакет отметок (saveEntries) проходит через Worker в объект компании ---
  {
    const co = await mk('batch');
    const st = await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Айгуль', payType: 'shift', rate: 1500 } });
    // Местная дата компании (+6): 40 и 5 дней назад — всегда разные месяцы
    const local = (n) => new Date(Date.now() + 360 * 60000 - n * DAY).toISOString().slice(0, 10);
    const d40 = local(40), d5 = local(5);
    const list = [d40, d5].map((date) => ({ staffId: st.data.staff.id, date, inTime: '09:00', outTime: '18:00' }));
    const r = await api('saveEntries', { biz: co.biz, token: co.token, entries: list });
    ok(r.ok && r.data.entries.length === 2 && r.data.entries.every((e) => e.source === 'admin'), 'Worker → объект компании: saveEntries сохраняет пакет', r);
    const rg = await api('range', { biz: co.biz, token: co.token, from: d40, to: d5 });
    eq(rg.ok && rg.data.entries.map((e) => e.date), [d40, d5], 'Worker: отметки пакета читаются обратно');
    const bad = await api('saveEntries', { biz: co.biz, token: co.token, entries: list });
    ok(!bad.ok && bad.code === 'bad' && /: время пересекается с другой отметкой$/.test(bad.error), 'Worker: повтор того же пакета — пересечение, ошибка с днём', bad);
    eq((await api('range', { biz: co.biz, token: co.token, from: d40, to: d5 })).data.entries.length, 2, 'Worker: после ошибки отметок столько же');
    eq((await api('saveEntries', { biz: co.biz, token: 'x.y', entries: list })).code, 'auth', 'Worker: saveEntries без входа — auth');
  }

  // --- Доработка 20.11: приход и уход за сотрудника (adminClockIn, closeEntry) проходят через Worker ---
  {
    const co = await mk('home');
    const st = await api('saveStaff', { biz: co.biz, token: co.token, staff: { name: 'Нурлан', payType: 'hour', rate: 200 } });
    const sid = st.data.staff.id;
    // Время по поясу компании (+6): приход 3 ч назад, уход час назад
    const hhmm = (ms) => new Date(ms + 360 * 60000).toISOString().slice(11, 16);
    const t0 = Date.now();
    const ac = await api('adminClockIn', { biz: co.biz, token: co.token, staffId: sid, time: hhmm(t0 - 3 * 3600000) });
    ok(ac.ok && ac.data.entry.source === 'admin' && ac.data.entry.outAt === '', 'Worker → объект компании: adminClockIn записывает приход', ac);
    const dup = await api('adminClockIn', { biz: co.biz, token: co.token, staffId: sid, time: hhmm(t0 - 3 * 3600000) });
    ok(!dup.ok && dup.code === 'bad' && /^Смена уже идёт — с /.test(dup.error), 'Worker: второй приход — ошибка', dup);
    const ce = await api('closeEntry', { biz: co.biz, token: co.token, id: ac.data.entry.id, time: hhmm(t0 - 3600000) });
    ok(ce.ok && ce.data.entry.date === ac.data.entry.date && ce.data.entry.inAt === ac.data.entry.inAt && Date.parse(ce.data.entry.outAt) - Date.parse(ce.data.entry.inAt) === 2 * 3600000, 'Worker: closeEntry закрывает смену, дата и приход прежние', ce);
    // Объект компании засыпает: новый экземпляр читает из SQLite то же самое
    const oe = env.BUSINESS.objects.get(co.biz);
    oe.obj = new Business(oe.ctx, env);
    const rg = await api('range', { biz: co.biz, token: co.token, from: ce.data.entry.date, to: ce.data.entry.date });
    eq(rg.ok && rg.data.entries.map((e) => [e.id, e.inAt, e.outAt]), [[ce.data.entry.id, ce.data.entry.inAt, ce.data.entry.outAt]], 'Worker: после перезапуска объекта отметка закрыта и на месте');
    eq((await api('closeEntry', { biz: co.biz, token: co.token, id: ac.data.entry.id, time: hhmm(t0 - 3600000) })).error, 'Смена уже закрыта', 'Worker: повторное закрытие — ошибка');
    eq((await api('adminClockIn', { biz: co.biz, token: 'x.y', staffId: sid, time: '09:00' })).code, 'auth', 'Worker: adminClockIn без входа — auth');
    eq((await api('closeEntry', { biz: co.biz, token: 'x.y', id: ac.data.entry.id, time: '09:00' })).code, 'auth', 'Worker: closeEntry без входа — auth');
  }
}

/* ================= 6. Пакет отметок saveEntries (specs/003): блоки двух месяцев, всё или ничего ================= */
{
  let now = Date.UTC(2026, 10, 13, 4, 0); // 13.11.2026 10:00 по Бишкеку
  const ctx = fakeCtx();
  const biz = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const reg = await biz.init({ businessName: 'Пакет', login: 'batch.owner', password: 'secret123' });
  ok(reg.ok, 'компания для проверки пакета');
  const token = reg.data.token;
  const call = (action, p = {}) => biz.handle(Object.assign({ action }, p), '1.1.1.1');
  const must = async (action, p) => { const r = await call(action, p); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  const writes = async (fn) => { const a = ctx.state.rowsWritten; await fn(); return ctx.state.rowsWritten - a; };
  const entryChunks = () => chunkRows(ctx).filter((c) => c.key.startsWith('entries|'));
  const dbEntries = () => entryChunks().reduce((all, c) => all.concat(c.rows), []).sort((a, b) => a._q - b._q).map((r) => { const o = Object.assign({}, r); delete o._q; return o; });
  const st = await must('saveStaff', { token, staff: { name: 'Айгуль', payType: 'shift', rate: 1500 } });
  const sid = st.staff.id;
  const e = (date, inTime = '09:00', outTime = '18:00') => ({ staffId: sid, date, inTime, outTime });

  // Пакет из дней октября и ноября: одна запись, одна транзакция, блоки обоих месяцев
  const flushes0 = biz.store.stats.flushes;
  let res;
  const w = await writes(async () => { res = await must('saveEntries', { token, entries: [e('2026-10-30'), e('2026-10-31', '22:00', '06:00'), e('2026-11-01', '09:00', '15:00'), e('2026-11-02')] }); });
  eq(res.entries.map((x) => x.date), ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02'], 'пакет из двух месяцев сохранён');
  eq(biz.store.stats.flushes - flushes0, 1, 'пакет — одна запись блоков (одна транзакция)');
  const keys = entryChunks().map((c) => c.key);
  ok(keys.some((k) => k.startsWith('entries|2026-10|')) && keys.some((k) => k.startsWith('entries|2026-11|')), 'отметки разложены по блокам октября и ноября', keys);
  ok(w === keys.length && w <= 8, 'строк SQLite — по числу затронутых блоков, не больше 8', { w, keys });
  eq(dbEntries(), res.entries, 'в базе ровно то, что в ответе');

  // Холодный старт: другой экземпляр объекта читает то же самое
  const cold = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const rg = await cold.handle({ action: 'range', token, from: '2026-10-30', to: '2026-11-02' }, 'x');
  eq(rg.ok && rg.data.entries.map((x) => x.id), res.entries.map((x) => x.id), 'после перезапуска отметки пакета на месте');
  const po = await cold.handle({ action: 'payroll', token, from: '2026-11-01', to: '2026-11-30' }, 'x');
  const pOct = await cold.handle({ action: 'payroll', token, from: '2026-10-01', to: '2026-10-31' }, 'x');
  eq([po.data.rows[0].shifts, po.data.rows[0].base, pOct.data.rows[0].shifts, pOct.data.rows[0].base], [2, 3000, 2, 3000], 'ведомость: по 2 смены в октябре и ноябре, ночная 31-го — в октябре');

  // Ошибка в третьем элементе: в базе и в кеше ничего не меняется
  const snapDb = JSON.stringify(chunkRows(ctx));
  const snapAll = JSON.stringify(biz.store.all('entries'));
  let bad;
  eq(await writes(async () => { bad = await call('saveEntries', { token, entries: [e('2026-10-28'), e('2026-11-05'), e('2026-11-01', '14:00', '16:00')] }); }), 0, 'пакет с ошибкой — ни одной строки SQLite');
  eq([bad.ok, bad.error, bad.code], [false, '1 ноября: время пересекается с другой отметкой', 'bad'], 'ошибка называет день');
  eq(JSON.stringify(chunkRows(ctx)), snapDb, 'пакет с ошибкой: блоки в базе прежние');
  eq(JSON.stringify(biz.store.all('entries')), snapAll, 'пакет с ошибкой: кеш прежний');
  biz.store.reset();
  eq(JSON.stringify(biz.store.all('entries')), snapAll, 'после сброса кеша — те же данные');
  const cold2 = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  eq((await cold2.handle({ action: 'range', token, from: '2026-10-01', to: '2026-11-30' }, 'x')).data.entries.length, 4, 'после перезапуска — те же 4 отметки');
  eq((await call('saveEntries', { token, entries: [e('2026-11-03'), e('2026-11-14')] })).error, '14 ноября: приход не может быть в будущем', 'будущий день — ошибка');
  eq((await call('saveEntries', { token, entries: Array.from({ length: 63 }, (_, i) => e('2026-11-0' + ((i % 9) + 1))) })).error, 'За один раз — не больше 62 смен', '63 элемента — ошибка');
  eq(JSON.stringify(chunkRows(ctx)), snapDb, 'после отказов база прежняя');

  // Сбой записи на втором блоке (лимит Cloudflare): первый блок откатывается вместе с ним
  const origExec = ctx.storage.sql.exec;
  let upserts = 0;
  ctx.storage.sql.exec = function (q, ...b) {
    if (/^\s*INSERT INTO chunks/i.test(q) && ++upserts === 2) throw new Error(QUOTA_MESSAGE);
    return origExec.call(this, q, ...b);
  };
  const mute = console.error; console.error = () => {};
  const qr = await call('saveEntries', { token, entries: [e('2026-10-27'), e('2026-11-06')] });
  console.error = mute;
  ctx.storage.sql.exec = origExec;
  ok(upserts >= 2, 'сбой случился на втором блоке', upserts);
  eq([qr.ok, qr.code], [false, 'quota'], 'сбой записи — ответ quota');
  eq(JSON.stringify(chunkRows(ctx)), snapDb, 'сбой на втором блоке: первый откатился, в базе ничего нового');
  eq(biz.store.all('entries').length, 4, 'сбой записи: кеш перечитан из базы — 4 отметки');
  const again = await call('saveEntries', { token, entries: [e('2026-10-27'), e('2026-11-06')] });
  ok(again.ok && biz.store.all('entries').length === 6, 'после сбоя тот же пакет сохраняется', again);
  eq((await call('saveEntries', { token: (await must('login', { pin: st.pin })).token, entries: [e('2026-11-07')] })).code, 'auth', 'токен сотрудника — отказ');
}

/* ================= 7. Приход и уход за сотрудника (доработка 20.11): объект компании пишет в SQLite, данные переживают сброс кеша ================= */
{
  const local = (d, t) => { const p = d.split('-'), q = t.split(':'); return Date.UTC(+p[0], +p[1] - 1, +p[2], +q[0], +q[1]) - 360 * 60000; };
  let now = local('2026-10-31', '12:00');
  const ctx = fakeCtx();
  const biz = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const reg = await biz.init({ businessName: 'Главная', login: 'home.owner', password: 'secret123' });
  ok(reg.ok, 'компания для прихода и ухода за сотрудника');
  const token = reg.data.token;
  const call = (action, p = {}) => biz.handle(Object.assign({ action }, p), '1.1.1.1');
  const must = async (action, p) => { const r = await call(action, p); if (!r.ok) throw new Error(action + ': ' + r.error); return r.data; };
  const writes = async (fn) => { const a = ctx.state.rowsWritten; await fn(); return ctx.state.rowsWritten - a; };
  const entryChunks = () => chunkRows(ctx).filter((c) => c.key.startsWith('entries|'));
  const dbEntries = () => entryChunks().reduce((all, c) => all.concat(c.rows), []).sort((a, b) => a._q - b._q).map((r) => { const o = Object.assign({}, r); delete o._q; return o; });
  const st = await must('saveStaff', { token, staff: { name: 'Нурлан', payType: 'hour', rate: 200 } });
  const sid = st.staff.id;
  // Ночная смена 31 октября 22:00–06:00: приход после полуночи — уже 1 ноября
  await must('saveShift', { token, shift: { staffId: sid, date: '2026-10-31', start: '22:00', end: '06:00', breakMin: 0 } });

  // adminClockIn: дата отметки — дата смены (31 октября), строка — в блоке октября
  now = local('2026-11-01', '01:30');
  let ac;
  const w1 = await writes(async () => { ac = await must('adminClockIn', { token, staffId: sid, time: '01:00', note: 'опоздал' }); });
  const entry = ac.entry;
  eq([entry.date, entry.inAt, entry.outAt, entry.source, entry.edited, entry.note], ['2026-10-31', '2026-11-01T01:00:00+06:00', '', 'admin', '1', 'опоздал'], 'adminClockIn через объект компании: дата смены, приход после полуночи');
  ok(w1 >= 1 && entryChunks().length === 1 && entryChunks()[0].key.startsWith('entries|2026-10|'), 'adminClockIn: строка записана в SQLite, в блок октября', { w1, keys: entryChunks().map((c) => c.key) });
  eq(dbEntries(), [entry], 'adminClockIn: в базе ровно то, что в ответе');
  biz.store.reset();
  eq(biz.store.all('entries'), [entry], 'adminClockIn: после сброса кеша отметка читается из базы');
  const cold = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const dash = await cold.handle({ action: 'dashboard', token }, 'x');
  ok(dash.ok && dash.data.onShift.some((x) => x.entry.id === entry.id), 'adminClockIn: после перезапуска сотрудник «На смене»', dash.data && dash.data.onShift);
  let dup;
  eq(await writes(async () => { dup = await call('adminClockIn', { token, staffId: sid, time: '01:10' }); }), 0, 'adminClockIn: второй приход — ни одной строки SQLite');
  eq([dup.ok, dup.error], [false, 'Смена уже идёт — с 01:00'], 'adminClockIn: второй приход — ошибка');

  // closeEntry: уход на дату прихода (1 ноября), дата отметки остаётся 31 октября — блок прежний
  now = local('2026-11-01', '07:00');
  let ce;
  const w2 = await writes(async () => { ce = await must('closeEntry', { token, id: entry.id, time: '06:00' }); });
  eq([ce.entry.id, ce.entry.date, ce.entry.inAt, ce.entry.outAt, ce.entry.note, ce.entry.edited], [entry.id, '2026-10-31', entry.inAt, '2026-11-01T06:00:00+06:00', 'опоздал', '1'], 'closeEntry через объект компании: уход записан, дата, приход и заметка прежние');
  ok(w2 >= 1 && entryChunks().length === 1 && entryChunks()[0].key.startsWith('entries|2026-10|'), 'closeEntry: строка обновлена в том же блоке октября', { w2, keys: entryChunks().map((c) => c.key) });
  eq(dbEntries(), [ce.entry], 'closeEntry: в базе ровно то, что в ответе');
  biz.store.reset();
  eq(biz.store.all('entries'), [ce.entry], 'closeEntry: после сброса кеша отметка закрыта');
  const cold2 = new BusinessLogic(ctx, {}, { now: () => now, randomBytes: rb });
  const oct = await cold2.handle({ action: 'payroll', token, from: '2026-10-01', to: '2026-10-31' }, 'x');
  eq(oct.ok && [oct.data.rows[0].shifts, oct.data.rows[0].hours, oct.data.rows[0].base], [1, 5, 1000], 'после перезапуска: в октябре 1 смена, 5 ч, 1000');
  let twice;
  eq(await writes(async () => { twice = await call('closeEntry', { token, id: entry.id, time: '06:30' }); }), 0, 'closeEntry: повторное закрытие — ни одной строки SQLite');
  eq(twice.error, 'Смена уже закрыта', 'closeEntry: повторное закрытие — ошибка');
  eq((await call('closeEntry', { token, id: 'nope', time: '06:30' })).error, 'Отметка не найдена — обновите страницу', 'closeEntry: нет отметки — ошибка');
  const wtok = (await must('login', { pin: st.pin })).token;
  eq((await call('adminClockIn', { token: wtok, staffId: sid, time: '06:30' })).code, 'auth', 'adminClockIn: токен сотрудника — отказ');
  eq((await call('closeEntry', { token: wtok, id: entry.id, time: '06:30' })).code, 'auth', 'closeEntry: токен сотрудника — отказ');
  eq(dbEntries(), [ce.entry], 'после ошибок и отказов база прежняя');
}

console.log(`\nТесты сервера: пройдено ${passed}, ошибок ${failed}`);
process.exit(failed ? 1 : 0);
