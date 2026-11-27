// Полный сценарий облака «Смены» через HTTP на локальном wrangler dev: node scripts/test-server-http.mjs
// Сначала в папке server/ запустите: wrangler dev --port 8787
// Адрес можно сменить: SMENA_API=http://127.0.0.1:8787 node scripts/test-server-http.mjs
const BASE = (process.env.SMENA_API || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const API = BASE + '/api';
const SITE = 'http://localhost:8880';
const RUN = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
// Свой адрес на каждый прогон, чтобы повторные запуски не упирались в лимит регистраций с адреса
const IP = '198.18.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) passed++; else { failed++; console.log('✗', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b }); }

async function send(body, opts = {}) {
  const headers = { 'Content-Type': 'text/plain;charset=UTF-8', 'CF-Connecting-IP': opts.ip || IP };
  if (opts.origin !== null) headers.Origin = opts.origin || SITE;
  const res = await fetch(opts.url || API, { method: opts.method || 'POST', headers, body: opts.method === 'GET' || opts.method === 'OPTIONS' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch (e) { /* не JSON */ }
  return { status: res.status, headers: res.headers, data };
}
async function api(action, payload = {}, opts) { return (await send(Object.assign({ action }, payload), opts)).data; }
async function must(action, payload, opts) {
  const r = await api(action, payload, opts);
  if (!r || !r.ok) throw new Error(action + ': ' + JSON.stringify(r));
  return r.data;
}

// Сервер запущен?
try {
  const r = await fetch(BASE + '/');
  const j = await r.json();
  if (!j || j.name !== 'smena-api') throw new Error('не smena-api');
} catch (e) {
  console.log('Нет ответа от ' + BASE + '. Запустите сервер: cd server && wrangler dev --port 8787');
  process.exit(2);
}

// Местная дата компании (Бишкек, +6)
const local = new Date(Date.now() + 360 * 60000);
const month = local.toISOString().slice(0, 7);
const lastDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();

try {
  // Служебное
  const root = await send(null, { url: BASE + '/', method: 'GET' });
  eq([root.status, root.data], [200, { ok: true, name: 'smena-api' }], 'GET /');
  eq([root.headers.get('x-content-type-options'), root.headers.get('cache-control')], ['nosniff', 'no-store'], 'заголовки безопасности');
  eq((await send(null, { method: 'GET' })).status, 405, 'GET /api — 405');

  // CORS
  const pre = await send(null, { method: 'OPTIONS' });
  eq([pre.status, pre.headers.get('access-control-allow-origin'), pre.headers.get('vary')], [204, SITE, 'Origin'], 'OPTIONS с сайта — 204 и разрешение');
  const preEvil = await send(null, { method: 'OPTIONS', origin: 'https://evil.example' });
  eq([preEvil.status, preEvil.headers.get('access-control-allow-origin')], [204, null], 'OPTIONS с чужого сайта — без разрешения');
  const evil = await send({ action: 'info', biz: 'zzzzzz' }, { origin: 'https://evil.example' });
  eq([evil.status, evil.headers.get('access-control-allow-origin')], [403, null], 'POST с чужого сайта — 403 без CORS');
  const prev = await send({ action: 'info', biz: 'zzzzzz' }, { origin: 'https://5f1a2b3c--smena-grafik.netlify.app' });
  eq([prev.status, prev.headers.get('access-control-allow-origin'), prev.data.code], [200, 'https://5f1a2b3c--smena-grafik.netlify.app', 'nobiz'], 'адрес деплоя Netlify разрешён');
  const prod = await send({ action: 'info', biz: 'zzzzzz' }, { origin: 'https://smena-grafik.netlify.app' });
  eq(prod.headers.get('access-control-allow-origin'), 'https://smena-grafik.netlify.app', 'основной сайт разрешён');

  // Разбор
  const big = await send(JSON.stringify({ action: 'info', pad: 'я'.repeat(40 * 1024) }));
  eq([big.status, big.data.ok], [413, false], 'тело больше 64 КБ — 413');
  eq((await send('{битый')).data.code, 'bad', 'битый JSON — bad');
  eq((await api('info', { biz: '12' })).code, 'nobiz', 'неверный формат кода компании — nobiz');
  eq((await api('info', { biz: 'zzzzzz' })).error, 'Компания не найдена. Проверьте код компании.', 'неизвестная компания — nobiz');

  // 1. Регистрация
  const businessName = 'Кофейня «Проверка ' + RUN + '»';
  const login = 'http-' + RUN;
  const reg = await api('register', { businessName, login, password: 'secret123', tzOffset: 360 });
  ok(reg.ok, 'register', reg);
  if (!reg.ok) throw new Error('регистрация не прошла — дальше нет смысла');
  const biz = reg.data.biz;
  eq(Object.keys(reg.data).sort(), ['adminLogin', 'biz', 'businessName', 'name', 'recoveryCode', 'role', 'token'], 'register: поля ответа');
  ok(/^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/.test(biz), 'register: код компании', biz);
  eq((await api('register', { businessName: 'Дубль', login: login.toUpperCase(), password: 'secret123' })).code, 'taken', 'логин занят');
  eq((await api('register', { businessName: 'Демо', login: 'demo', password: 'secret123' })).code, 'taken', 'demo зарезервирован');
  let token = reg.data.token;

  // 2. adminInit
  const init = await must('adminInit', { biz, token });
  eq([init.adminLogin, init.canExport, init.demo, init.settings.businessName, init.staff.length], [login, false, false, businessName, 0], 'adminInit: пустой кабинет, без выгрузки в Google');
  const info = await must('info', { biz: biz.slice(0, 3).toUpperCase() + '-' + biz.slice(3).toUpperCase() });
  eq([info.biz, info.businessName, info.ready], [biz, businessName, true], 'info по коду с дефисом');
  eq((await api('ещёНеБывало', { biz, token })).error, 'Неизвестное действие', 'неизвестное действие');

  // 3. Сотрудник
  const st = await must('saveStaff', { biz, token, staff: { name: 'Айгерим', position: 'Бариста', payType: 'hour', rate: 200 } });
  ok(/^\d{6}$/.test(st.pin), 'saveStaff: выдан код', st.pin);

  // 4. Вход сотрудника по коду компании и своему коду
  const wl = await must('login', { biz: biz.toUpperCase(), pin: st.pin });
  eq([wl.role, wl.name], ['worker', 'Айгерим'], 'вход сотрудника');
  eq((await api('login', { biz, pin: '000001' })).code, 'pin', 'неверный код сотрудника');

  // 5–6. Смена
  const ci = await must('clockIn', { biz, token: wl.token });
  ok(ci.open && ci.open.inAt, 'clockIn: смена идёт');
  const co = await must('clockOut', { biz, token: wl.token });
  ok(!co.open, 'clockOut: смена закрыта');

  // 7. Ведомость
  const pr = await must('payroll', { biz, token, from: month + '-01', to: month + '-' + String(lastDay).padStart(2, '0') });
  eq([pr.rows.length, pr.rows[0] && pr.rows[0].name], [1, 'Айгерим'], 'payroll: строка сотрудника');

  // 8. Все данные
  const ex = await must('exportAll', { biz, token });
  eq([ex.businessName, ex.staff.length, ex.entries.length], [businessName, 1, 1], 'exportAll');
  ok(!JSON.stringify(ex).includes('pinHash') && !JSON.stringify(ex).includes('"_q"'), 'exportAll: без хешей и служебных полей');
  eq((await api('exportAll', { biz, token: wl.token })).code, 'auth', 'exportAll: сотруднику нельзя');

  // 8a. Пакет отметок (specs/003): дни двух разных месяцев одним запросом; повтор — пересечение, ничего не записано
  const dayAgo = (n) => new Date(Date.now() + 360 * 60000 - n * 86400000).toISOString().slice(0, 10);
  const batchList = [40, 5].map((n) => ({ staffId: st.staff.id, date: dayAgo(n), inTime: '09:00', outTime: '18:00' }));
  const se = await must('saveEntries', { biz, token, entries: batchList });
  eq(se.entries.map((e) => [e.date, e.source]), batchList.map((e) => [e.date, 'admin']), 'saveEntries: пакет из двух месяцев');
  const seBad = await api('saveEntries', { biz, token, entries: batchList });
  ok(!seBad.ok && /: время пересекается с другой отметкой$/.test(seBad.error), 'saveEntries: повтор пакета — пересечение, ошибка с днём', seBad);
  eq((await must('range', { biz, token, from: dayAgo(40), to: dayAgo(5) })).entries.filter((e) => e.source === 'admin').length, 2, 'saveEntries: после ошибки отметок столько же');
  eq((await api('saveEntries', { biz, token: wl.token, entries: batchList })).code, 'auth', 'saveEntries: сотруднику нельзя');

  // 9. Смена логина
  const newLogin = login + '-new';
  const cc = await must('changeCredentials', { biz, token, oldPassword: 'secret123', newLogin });
  eq(cc.login, newLogin, 'changeCredentials: новый логин');
  token = cc.token;

  // 10. Вход по новому логину
  const al = await must('adminLogin', { login: newLogin.toUpperCase(), password: 'secret123' });
  eq([al.biz, al.role], [biz, 'admin'], 'adminLogin по новому логину');
  eq(await api('adminLogin', { login, password: 'secret123' }), { ok: false, error: 'Неверный логин или пароль', code: 'password' }, 'старый логин не входит, ошибка общая');

  // 10a. Вторая компания: токены одной компании в другой не работают (секрет подписи у каждой свой)
  const IP2 = '198.18.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
  const nameB = 'Соседи ' + RUN;
  const regB = await api('register', { businessName: nameB, login: 'http-b-' + RUN, password: 'secret123' }, { ip: IP2 });
  ok(regB.ok, 'вторая компания', regB);
  if (regB.ok) {
    eq((await api('adminInit', { biz: regB.data.biz, token })).code, 'auth', 'токен админа A в компании B — auth');
    eq((await api('exportAll', { biz, token: regB.data.token })).code, 'auth', 'токен админа B в компании A — auth');
    eq((await api('me', { biz: regB.data.biz, token: wl.token })).code, 'auth', 'токен сотрудника A в компании B — auth');
    eq((await api('deleteBusiness', { biz: regB.data.biz, token, password: 'secret123', confirm: nameB })).code, 'auth', 'чужую компанию своим токеном не удалить');
    // Перебор логинов через смену логина: без входа ответ не выдаёт, занят ли логин
    eq((await api('changeCredentials', { biz, token: 'x.y', oldPassword: 'nope', newLogin: 'http-b-' + RUN })).code, 'auth', 'смена логина без входа — auth, а не «занят»');
    eq((await api('changeCredentials', { biz, token, oldPassword: 'nope', newLogin: 'http-b-' + RUN })).code, 'password', 'с неверным паролем — тоже не «занят»');

    // Неверные коды сотрудников с одного адреса по всем компаниям: 20 за 15 минут (счётчик в реестре)
    // В ядре своя пауза по компании (10 неверных за 10 минут), в компании A одна ошибка уже была (шаг 4),
    // поэтому раскладываем 20 ошибок по трём компаниям: 9 + 10 + 1
    const stB = await must('saveStaff', { biz: regB.data.biz, token: regB.data.token, staff: { name: 'Нурлан' } });
    const regC = await api('register', { businessName: 'Третья ' + RUN, login: 'http-c-' + RUN, password: 'secret123' }, { ip: IP2 });
    ok(regC.ok, 'третья компания', regC);
    const stC = await must('saveStaff', { biz: regC.data.biz, token: regC.data.token, staff: { name: 'Асель' } });
    const PIN_IP = '198.21.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
    const other = (pin) => (pin === '135792' ? '135793' : '135792');
    const pins = [];
    for (let i = 0; i < 9; i++) pins.push((await api('login', { biz, pin: other(st.pin) }, { ip: PIN_IP })).code);
    for (let i = 0; i < 10; i++) pins.push((await api('login', { biz: regB.data.biz, pin: other(stB.pin) }, { ip: PIN_IP })).code);
    pins.push((await api('login', { biz: regC.data.biz, pin: other(stC.pin) }, { ip: PIN_IP })).code);
    eq(pins, Array(20).fill('pin'), '20 неверных кодов в трёх компаниях — «неверный код»');
    const pinLim = await api('login', { biz: regC.data.biz, pin: stC.pin }, { ip: PIN_IP });
    ok(pinLim.code === 'limit' && /с этой сети/.test(pinLim.error), 'дальше с этого адреса — пауза даже с верным кодом', pinLim);
    ok((await api('login', { biz: regC.data.biz, pin: stC.pin }, { ip: IP2 })).ok, 'с другого адреса сотрудник входит');
    await must('deleteBusiness', { biz: regC.data.biz, token: regC.data.token, password: 'secret123', confirm: 'Третья ' + RUN });
  }

  // 10b. Гонки: три регистрации одного логина одновременно — проходит ровно одна
  const raceLogin = 'race-' + RUN;
  const race = await Promise.all([1, 2, 3].map((i) => api('register', { businessName: 'Гонка ' + i + ' ' + RUN, login: raceLogin, password: 'secret123' }, { ip: '198.19.' + Math.floor(Math.random() * 250) + '.' + i })));
  eq(race.map((x) => (x.ok ? 'ok' : x.code)).sort(), ['ok', 'taken', 'taken'], 'параллельная регистрация одного логина — одна успешная');
  const racer = (race.find((x) => x.ok) || {}).data;
  if (racer) {
    // Две смены логина одной компании одновременно: побеждает одна, второй логин занятым не остаётся
    const ccs = await Promise.all(['a', 'b'].map((s) => api('changeCredentials', { biz: racer.biz, token: racer.token, oldPassword: 'secret123', newLogin: raceLogin + '-' + s })));
    eq(ccs.filter((x) => x.ok).length, 1, 'одновременная смена логина — успешна одна');
    const win = ccs.find((x) => x.ok);
    if (win) {
      const winner = win.data.login;
      const loser = winner === raceLogin + '-a' ? raceLogin + '-b' : raceLogin + '-a';
      const w = await api('adminLogin', { login: winner, password: 'secret123' }, { ip: IP2 });
      ok(w.ok && w.data.biz === racer.biz, 'логин победителя входит');
      eq((await api('adminLogin', { login: loser, password: 'secret123' }, { ip: IP2 })).code, 'password', 'второй новый логин не входит');
      // Свободен ли второй логин: смена на него проходит (и сразу обратно не нужна — компанию удалим)
      const back = await api('changeCredentials', { biz: racer.biz, token: w.data.token, oldPassword: 'secret123', newLogin: loser });
      ok(back.ok && back.data.login === loser, 'второй новый логин свободен', back);
      if (back.ok) {
        const raceName = 'Гонка ' + (race.findIndex((x) => x.ok) + 1) + ' ' + RUN;
        eq(await api('deleteBusiness', { biz: racer.biz, token: back.data.token, password: 'secret123', confirm: raceName }), { ok: true, data: { ok: true } }, 'компания из гонки удалена');
      }
    }
  }

  // 10c. Серия неудачных входов с одного адреса: неизвестные логины, неверные пароли и код восстановления — один счётчик
  const FAIL_IP = '198.20.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250);
  for (let i = 0; i < 26; i++) await api('adminLogin', { login: 'ghost-' + RUN + '-' + i, password: 'x' }, { ip: FAIL_IP });
  const wrongs = [];
  for (let i = 0; i < 3; i++) wrongs.push((await api('adminLogin', { login: newLogin, password: 'wrong' + i }, { ip: FAIL_IP })).code);
  wrongs.push((await api('recover', { login: newLogin, recoveryCode: 'AAAA-AAAA-AAAA', newPassword: 'secret456' }, { ip: FAIL_IP })).code);
  eq(wrongs, ['password', 'password', 'password', 'password'], 'неверные пароли и код у существующего логина');
  eq((await api('adminLogin', { login: newLogin, password: 'secret123' }, { ip: FAIL_IP })).code, 'limit', '30 неудач с адреса — пауза и для верного пароля');
  ok((await api('adminLogin', { login: newLogin, password: 'secret123' })).ok, 'с другого адреса владелец входит');

  // 10d. Пауза после 10 неверных паролей в кабинете за час (украденный токен не подберёт пароль).
  // Одна ошибка уже была в 10a (смена логина с неверным паролем), поэтому здесь ещё 9.
  const pw = [];
  for (let i = 0; i < 9; i++) pw.push((await api('newRecoveryCode', { biz, token, password: 'guess' + i })).code);
  eq(pw, Array(9).fill('password'), 'всего 10 неверных паролей — пока «неверный пароль»');
  eq((await api('newRecoveryCode', { biz, token, password: 'secret123' })).code, 'limit', '11-я попытка — пауза даже с верным паролем');
  eq((await api('deleteBusiness', { biz, token, password: 'secret123', confirm: businessName })).code, 'limit', 'пауза и на удаление кабинета');
  ok((await api('adminInit', { biz, token })).ok, 'пауза не выкидывает из кабинета');

  // 11. Восстановление (снимает и паузу паролей)
  eq((await api('recover', { login: newLogin, recoveryCode: 'AAAA-BBBB-CCCC', newPassword: 'secret456' })).error, 'Неверный логин или код восстановления', 'recover: неверный код');
  const rec = await must('recover', { login: newLogin, recoveryCode: reg.data.recoveryCode.toLowerCase(), newPassword: 'secret456' });
  ok(rec.biz === biz && rec.role === 'admin' && rec.token && rec.recoveryCode !== reg.data.recoveryCode, 'recover: вход и новый код', rec);
  eq((await api('adminInit', { biz, token })).code, 'auth', 'recover: старые входы сброшены');
  token = rec.token;

  // 12. Новый код восстановления
  eq((await api('newRecoveryCode', { biz, token, password: 'wrong' })).code, 'password', 'newRecoveryCode: неверный пароль');
  const nrc = await must('newRecoveryCode', { biz, token, password: 'secret456' });
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(nrc.recoveryCode) && nrc.recoveryCode !== rec.recoveryCode, 'newRecoveryCode');

  // 13. Удаление
  eq((await api('deleteBusiness', { biz, token, password: 'secret456', confirm: 'не то' })).code, 'bad', 'deleteBusiness: неточное название');
  eq(await api('deleteBusiness', { biz, token, password: 'secret456', confirm: businessName }), { ok: true, data: { ok: true } }, 'deleteBusiness');

  // 14. После удаления
  eq((await api('info', { biz })).code, 'nobiz', 'info после удаления — nobiz');
  eq((await api('adminLogin', { login: newLogin, password: 'secret456' })).code, 'password', 'логин удалённой компании не входит');
  const again = await api('register', { businessName: 'Снова ' + RUN, login: newLogin, password: 'secret123' });
  ok(again.ok && again.data.biz !== biz, 'логин свободен, код компании новый', again);
  if (again.ok) {
    await must('deleteBusiness', { biz: again.data.biz, token: again.data.token, password: 'secret123', confirm: 'Снова ' + RUN });
  }
  if (regB.ok) {
    await must('deleteBusiness', { biz: regB.data.biz, token: regB.data.token, password: 'secret123', confirm: nameB });
    eq((await api('info', { biz: regB.data.biz })).code, 'nobiz', 'вторая компания удалена');
  }

  // 15. Исправления после финального ревью: сброс блокировки с паролем, смена логина без потери входа,
  // параллельные попытки, «логин занят», сеть /48, код в русской раскладке, кавычки в названии
  const rnd = () => Math.floor(Math.random() * 250);
  const PW3 = 'h' + Math.random().toString(36).slice(2, 12) + 'Q7'; // случайный пароль на прогон
  const IP3 = '198.22.' + rnd() + '.' + rnd();
  const nameQ = 'Кафе «Кавычки ' + RUN + '»';
  const loginQ = 'http-q-' + RUN;
  const regQ = await api('register', { businessName: nameQ, login: loginQ, password: PW3 }, { ip: IP3 });
  ok(regQ.ok, 'компания для проверок после ревью', regQ);
  if (regQ.ok) {
    const bq = regQ.data.biz;
    const tq = regQ.data.token;
    const raw = await send({ action: 'exportAll', biz: bq, token: tq });
    ok(raw.data.ok && raw.data.data.businessName === nameQ && raw.headers.get('content-type') === 'application/json; charset=utf-8', 'выгрузка готовой строкой — формат ответа прежний');

    // C2: снять паузу входа — только с текущим паролем
    eq((await api('resetLoginLocks', { biz: bq, token: tq })).code, 'password', 'сброс блокировки без пароля — password');
    eq(await api('resetLoginLocks', { biz: bq, token: tq, password: PW3 }), { ok: true, data: { ok: true } }, 'сброс блокировки с паролем');

    // Смена логина: длинный пароль и логин не строкой — отказ, вход прежним логином работает
    eq((await api('changeCredentials', { biz: bq, token: tq, oldPassword: PW3, newLogin: loginQ + '-long', newPassword: 'a'.repeat(129) })).error, 'Пароль — не длиннее 128 символов', 'новый логин + пароль длиннее 128 — отказ');
    eq((await api('changeCredentials', { biz: bq, token: tq, oldPassword: PW3, newLogin: [loginQ + '-arr'] })).code, 'bad', 'логин массивом — отказ');
    const alq = await api('adminLogin', { login: loginQ, password: PW3 }, { ip: IP3 });
    ok(alq.ok && alq.data.biz === bq, 'после отказов владелец входит прежним логином', alq);
    ok((await api('adminInit', { biz: bq, token: tq })).ok, 'и старый токен работает');
    eq((await api('adminLogin', { login: loginQ + '-long', password: PW3 }, { ip: IP3 })).code, 'password', 'несостоявшийся логин за компанией не остался');

    // security-4: пачка параллельных неверных паролей с одного адреса — проверено не больше 30
    const BIP = '198.23.' + rnd() + '.' + rnd();
    const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => api('adminLogin', { login: loginQ, password: 'burst' + i }, { ip: BIP })));
    const bt = {};
    burst.forEach((x) => { bt[x.code] = (bt[x.code] || 0) + 1; });
    ok((bt.password || 0) + (bt.throttle || 0) <= 30 && (bt.limit || 0) >= 10, '40 параллельных неверных паролей — проверено не больше 30', bt);
    eq((await api('adminLogin', { login: loginQ, password: PW3 }, { ip: IP3 })).code, 'throttle', 'компания на паузе после серии');
    ok((await api('resetLoginLocks', { biz: bq, token: tq, password: PW3 })).ok, 'владелец снимает паузу паролем');
    const alq2 = await api('adminLogin', { login: loginQ, password: PW3 }, { ip: IP3 });
    ok(alq2.ok, 'и входит', alq2);

    // ux-9: код восстановления, набранный частично кириллицей
    const TW = { A: 'а', B: 'в', C: 'с', E: 'е', H: 'н', K: 'к', M: 'м', P: 'р', T: 'т', X: 'х', Y: 'у' };
    const cyr = regQ.data.recoveryCode.replace(/[ABCEHKMPTXY]/g, (ch) => TW[ch]);
    const recq = await api('recover', { login: loginQ, recoveryCode: cyr, newPassword: PW3 + 'n' }, { ip: IP3 });
    ok(recq.ok && recq.data.biz === bq, 'восстановление кодом в русской раскладке', recq);

    // C3: удаление — кавычки и регистр в названии не важны
    if (recq.ok) {
      const confirmQ = nameQ.replace(/[«»]/g, '"').toUpperCase();
      eq(await api('deleteBusiness', { biz: bq, token: recq.data.token, password: PW3 + 'n', confirm: confirmQ }), { ok: true, data: { ok: true } }, 'удаление: прямые кавычки и верхний регистр — подходит');
      const again2 = await api('register', { businessName: 'Снова Q ' + RUN, login: loginQ, password: PW3 }, { ip: IP3 });
      ok(again2.ok, 'логин освобождён', again2);
      if (again2.ok) await must('deleteBusiness', { biz: again2.data.biz, token: again2.data.token, password: PW3, confirm: 'Снова Q ' + RUN });
    }
  }

  // security-6: «логин занят» с одного адреса — 20 в сутки, потом limit
  const TIP = '198.24.' + rnd() + '.' + rnd();
  const takenCodes = [];
  for (let i = 0; i < 20; i++) takenCodes.push((await api('register', { businessName: 'Демо', login: 'demo', password: PW3 }, { ip: TIP })).code);
  eq(takenCodes, Array(20).fill('taken'), '20 ответов «занят» с адреса');
  eq(await api('register', { businessName: 'Демо', login: 'demo', password: PW3 }, { ip: TIP }), { ok: false, error: 'Слишком много попыток регистрации, попробуйте завтра', code: 'limit' }, 'дальше с этого адреса — limit');

  // security-6: тот же счётчик у смены логина в своём кабинете (адрес и компания)
  {
    const LIM = { ok: false, error: 'Слишком много попыток регистрации, попробуйте завтра', code: 'limit' };
    const ownName = 'Оракул ' + RUN;
    const r6 = await api('register', { businessName: ownName, login: 'cc6-' + RUN, password: PW3 }, { ip: '198.25.' + rnd() + '.' + rnd() });
    ok(r6.ok, 'кабинет для проверки смены логина', r6);
    if (r6.ok) {
      const cc6 = (newLogin, ip) => api('changeCredentials', { biz: r6.data.biz, token: r6.data.token, oldPassword: PW3, newLogin }, { ip });
      eq(await cc6('demo', TIP), LIM, 'смена логина с адреса, исчерпавшего проверки, — limit');
      eq(await cc6('free6-' + RUN, TIP), LIM, 'и на свободный логин — limit: ответ не выдаёт, свободен ли логин');
      const CIP = '198.26.' + rnd() + '.' + rnd();
      const codes6 = [];
      for (let i = 0; i < 20; i++) codes6.push((await cc6('admin', CIP)).code);
      eq(codes6, Array(20).fill('taken'), 'смена логина: 20 ответов «занят»');
      eq(await cc6('admin', '198.27.' + rnd() + '.' + rnd()), LIM, 'та же компания с нового адреса — limit (счётчик компании)');
      ok((await api('adminLogin', { login: 'cc6-' + RUN, password: PW3 })).ok, 'свой кабинет открывается прежним логином');
      await must('deleteBusiness', { biz: r6.data.biz, token: r6.data.token, password: PW3, confirm: ownName });
    }
  }

  // security-5: из одной сети IPv6 /48 — не больше 15 регистраций в сутки
  const net48 = '2001:db8:' + Math.floor(Math.random() * 65535).toString(16) + ':';
  const made = [];
  const p48codes = [];
  for (let i = 1; i <= 16; i++) {
    const nm = 'Сеть ' + i + ' ' + RUN;
    const r = await api('register', { businessName: nm, login: 'v6-' + RUN + '-' + i, password: PW3 }, { ip: net48 + i.toString(16) + '::5' });
    p48codes.push(r.ok ? 'ok' : r.code);
    if (r.ok) made.push({ biz: r.data.biz, token: r.data.token, confirm: nm });
  }
  eq([p48codes.filter((x) => x === 'ok').length, p48codes[15]], [15, 'limit'], 'из одной /48 — 15 регистраций, 16-я — limit');
  for (const m of made) await must('deleteBusiness', { biz: m.biz, token: m.token, password: PW3, confirm: m.confirm });
} catch (e) {
  failed++;
  console.log('✗ сценарий прерван:', e.message);
}

console.log(`\nHTTP-тесты сервера (${BASE}): пройдено ${passed}, ошибок ${failed}`);
process.exit(failed ? 1 : 0);
