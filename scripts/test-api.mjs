// Тесты клиентского слоя данных (js/api.js): node scripts/test-api.mjs
// js/core.js и js/api.js запускаются в песочнице Node (vm) с поддельными window, localStorage,
// location, history, fetch, confirm и crypto. Сеть не нужна: облако и Apps Script — поддельные.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const coreSrc = fs.readFileSync(path.join(here, '../js/core.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(here, '../js/api.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; } else { failed++; console.log('✗', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b }); }
async function err(p) { try { await p; return null; } catch (e) { return e; } }
function throws(fn) { try { fn(); return null; } catch (e) { return e; } }

const SITE = 'https://smena-grafik.netlify.app/';
const PROD = 'https://smena-api.smena-dc4.workers.dev';
const SCRIPT = 'https://script.google.com/macros/s/AKfycbxTESTscriptIDabcdefghijkl12345/exec';
const SCRIPT2 = 'https://script.google.com/macros/s/AKfycbyOTHERscriptIDzyxwvutsrqp98765/exec';
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const C_LINK = '#c=' + b64url(SCRIPT);
const session = (where, token = 'T-old', role = 'worker') => JSON.stringify({ token, role, name: 'Кто-то', where });

/* ---------- Поддельные серверы ---------- */
const okR = (data) => ({ ok: true, data });
const badR = (error, code) => ({ ok: false, error, code });
const COMPANIES = { k7m2qd: 'Пекарня «Тандыр»', abcdef: 'Барбершоп «Усы»' };

// Коды ошибок как у настоящего сервера: неверный пароль — 'password', неверный код сотрудника — 'pin' (так отвечает ядро)
function cloudServer(b) {
  if (b.action === 'register') {
    if (b.login === 'taken') return badR('Этот логин уже занят', 'taken');
    if (b.login === 'flood') return badR('Слишком много регистраций, попробуйте завтра', 'limit');
    return okR({ biz: 'k7m2qd', token: 'T-reg', role: 'admin', name: 'Администратор', adminLogin: b.login, businessName: b.businessName, recoveryCode: 'ABCD-EFGH-JKMN' });
  }
  if (b.action === 'adminLogin') {
    if (b.login === 'nobizowner') return okR({ token: 'T-nb', role: 'admin', name: 'Администратор' });
    if (b.login === 'evilbiz') return okR({ token: 'T-eb', role: 'admin', name: 'Администратор', biz: '../k7m2qd' });
    if (b.login === 'limited') return badR('Слишком много попыток. Попробуйте через 10 мин.', 'limit');
    return b.login === 'owner' && b.password === 'secret1' ? okR({ token: 'T-adm', role: 'admin', name: 'Администратор', biz: 'k7m2qd' }) : badR('Неверный логин или пароль', 'password');
  }
  if (b.action === 'recover') return String(b.recoveryCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === 'ABCDEFGHJKMN' ? okR({ biz: 'k7m2qd', token: 'T-rec', role: 'admin', name: 'Администратор', recoveryCode: 'WXYZ-2345-6789' }) : badR('Неверный логин или код восстановления', 'password');
  if (!COMPANIES[b.biz]) return badR('Компания не найдена. Проверьте код компании.', 'nobiz');
  if (b.action === 'info') return okR({ businessName: COMPANIES[b.biz], ready: true });
  if (b.action === 'login') {
    if (b.pin === '999999') return badR('Войдите по своему коду', 'auth');
    return b.pin === '123456' ? okR({ token: 'T-w', role: 'worker', name: 'Айгерим' }) : badR('Неверный код', 'pin');
  }
  if (!b.token || b.token === 'T-expired') return badR('Войдите заново', 'auth');
  if (b.action === 'deleteBusiness') return okR({ ok: true });
  if (b.action === 'resetLoginLocks') return b.password === 'secret1' ? okR({ ok: true }) : badR('Неверный пароль', 'password');
  return okR({ echo: b.action });
}
function sheetServer(b) {
  if (b.action === 'info') return okR({ businessName: 'Кафе из таблицы', ready: true });
  if (b.action === 'adminLogin') return b.password === 'sheetpass' ? okR({ token: 'G-adm', role: 'admin', name: 'Админ' }) : badR('Неверный логин или пароль', 'auth');
  if (b.action === 'login') return b.pin === '654321' ? okR({ token: 'G-w', role: 'worker', name: 'Сотрудник' }) : badR('Неверный код', 'auth');
  if (!b.token) return badR('Войдите заново', 'auth');
  return okR({ echo: b.action });
}
function respond(body, status = 200) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)) });
}
function defaultFetch(url, body) {
  return respond(url.indexOf('https://script.google.com/') === 0 ? sheetServer(body) : cloudServer(body));
}

/* ---------- Браузер в песочнице ---------- */
// opts.storageFail: 'all' — любые вызовы хранилища бросают; 'access' — бросает само обращение к localStorage
// (cookie запрещены); 'write' — запись бросает (переполнено), чтение работает и отдаёт старое.
function makeEnv(opts = {}) {
  const store = new Map(Object.entries(opts.storage || {}));
  const boom = () => { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }); };
  const localStorage = {
    getItem: (k) => (opts.storageFail === 'all' ? boom() : store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { if (opts.storageFail === 'all' || opts.storageFail === 'write') boom(); store.set(k, String(v)); },
    removeItem: (k) => { if (opts.storageFail === 'all') boom(); store.delete(k); }
  };
  let url = new URL(opts.url || SITE);
  const location = {
    get href() { return url.href; }, get origin() { return url.origin; }, get pathname() { return url.pathname; },
    get search() { return url.search; }, get hash() { return url.hash; }, get hostname() { return url.hostname; }
  };
  const history = { replaceState: (_s, _t, next) => { url = new URL(next, url); } };
  const env = { store, confirms: [], fetches: [], authLost: [] };
  const ctx = {
    location, history,
    fetch: (u, init) => {
      const body = JSON.parse(init.body);
      env.fetches.push({ url: u, body, init });
      return (opts.fetch || defaultFetch)(u, body);
    },
    confirm: (msg) => { env.confirms.push(msg); return typeof opts.confirm === 'function' ? opts.confirm(msg) : !!opts.confirm; },
    crypto: { getRandomValues: (a) => { const r = webcrypto.getRandomValues(new Uint8Array(a.length)); for (let i = 0; i < a.length; i++) a[i] = r[i]; return a; } },
    setTimeout, clearTimeout, AbortController, console,
    SMENA_CONFIG: opts.config
  };
  if (opts.storageFail === 'access') Object.defineProperty(ctx, 'localStorage', { get: boom });
  else ctx.localStorage = localStorage;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx, { filename: 'core.js' });
  vm.runInContext(apiSrc, ctx, { filename: 'api.js' });
  env.Api = ctx.Api;
  env.Api.onAuthLost((e) => env.authLost.push(e.code));
  env.hash = () => url.hash;
  env.setHash = (h) => { url = new URL(h, url); }; // адрес поменялся без перезагрузки (вставили ссылку в открытую вкладку)
  env.href = () => url.href;
  env.last = () => env.fetches[env.fetches.length - 1];
  return env;
}

/* ---------- 1. Какой режим ---------- */
{
  const e = makeEnv();
  eq(e.Api.mode(), 'cloud', 'новое устройство — облако');
  eq([e.Api.session(), e.Api.biz(), e.Api.linkHash()], [null, '', ''], 'без входа и без компании');
  eq(e.Api.cloudApi(), PROD, 'адрес облака по умолчанию');
  eq(e.Api.workerLink(), SITE, 'без компании ссылка для сотрудников — просто сайт');
  for (const k of ['call', 'mode', 'session', 'saveSession', 'logout', 'connect', 'disconnect', 'scriptId', 'demoHints', 'resetDemo', 'onAuthLost',
    'isApiUrl', 'apiUrl', 'linkHash', 'keepLinkInAddress', 'workerLink', 'loginAdmin', 'loginWorker', 'register', 'recover',
    'biz', 'setBiz', 'forgetBiz', 'bizLabel', 'cloudApi', 'normRecovery', 'recoveryHasJunk', 'readLink']) ok(typeof e.Api[k] === 'function', 'Api.' + k + ' на месте');
}
{
  const e = makeEnv({ config: { apiUrl: SCRIPT } });
  eq([e.Api.mode(), e.Api.linkHash()], ['google', ''], 'SMENA_CONFIG.apiUrl → google, адрес не попадает в хвост');
}
eq(makeEnv({ storage: { 'smena.api': SCRIPT } }).Api.mode(), 'google', 'сохранённая таблица → google');
{
  const e = makeEnv({ storage: { 'smena.session': session('demo') } });
  eq(e.Api.mode(), 'demo', 'открыт демо-вход → демо');
  eq(e.Api.session().where, 'demo', 'демо-сессия действует');
}
{
  const e = makeEnv({ storage: { 'smena.session': session('demo'), 'smena.api': SCRIPT } });
  eq([e.Api.mode(), e.Api.session()], ['google', null], 'таблица главнее демо-входа');
}
{
  const e = makeEnv({ storage: { 'smena.session': session('cloud:abcdef'), 'smena.biz': 'k7m2qd' } });
  eq([e.Api.mode(), e.Api.session()], ['cloud', null], 'вход в другую компанию не действует');
  const e2 = makeEnv({ storage: { 'smena.session': session('cloud:k7m2qd') } });
  eq(e2.Api.session(), null, 'облачный вход без кода компании на устройстве не действует');
  const e3 = makeEnv({ storage: { 'smena.session': session(SCRIPT) } });
  eq(e3.Api.session(), null, 'вход в отключённую таблицу не действует');
}

/* ---------- 2. Демо-администратор ---------- */
{
  const e = makeEnv();
  const d = await e.Api.loginAdmin('demo', 'demo123');
  eq([d.role, e.Api.mode(), e.Api.session().where, e.Api.session().role], ['admin', 'demo', 'demo', 'admin'], 'demo / demo123 открывает демо');
  const init = await e.Api.call('adminInit');
  ok(init.demo === true && init.staff.length === 6, 'админка демо с данными кофейни', init.staff && init.staff.length);
  eq(e.fetches.length, 0, 'демо не ходит в сеть');
  eq([e.Api.linkHash(), e.Api.workerLink()], ['', SITE], 'в демо ссылка для сотрудников — просто сайт');
  e.Api.logout();
  eq([e.Api.mode(), e.Api.session()], ['cloud', null], 'после выхода из демо — снова облако');
  const bad = await err(e.Api.loginAdmin(' Demo ', 'wrong1'));
  eq([bad && bad.code, e.authLost.length, e.fetches.length, e.Api.mode()], ['password', 0, 0, 'cloud'], 'неверный пароль демо: ошибка ядра без «сессия потеряна» и без сети');
  const again = await e.Api.loginAdmin('DEMO', 'demo123');
  eq([again.role, e.Api.mode()], ['admin', 'demo'], 'логин demo без учёта регистра');
}
{
  // Старый start.js: Api.call('adminLogin') + Api.saveSession(data)
  const e = makeEnv();
  const d = await e.Api.call('adminLogin', { login: 'demo', password: 'demo123' });
  e.Api.saveSession(d);
  eq([e.Api.mode(), e.Api.session().where, e.fetches.length], ['demo', 'demo', 0], 'старый вход call(adminLogin) + saveSession тоже открывает демо');
}

/* ---------- 3. Демо-сотрудник ---------- */
{
  const e = makeEnv();
  const hints = e.Api.demoHints();
  ok(hints.staff.length >= 5 && /^\d{6}$/.test(hints.staff[0].pin), 'подсказки демо с кодами сотрудников');
  const w = await e.Api.loginWorker(hints.staff[0].pin, { demo: true });
  eq([w.role, e.Api.session().where, e.Api.session().role, e.Api.mode()], ['worker', 'demo', 'worker', 'demo'], 'демо-сотрудник вошёл');
  const me = await e.Api.call('me');
  eq(me.staff.name, hints.staff[0].name, 'кабинет демо-сотрудника');
  eq(e.fetches.length, 0, 'демо-сотрудник не ходит в сеть');
  e.Api.logout();
  eq(e.Api.mode(), 'cloud', 'после выхода демо-сотрудника — облако');
  const x = await err(e.Api.loginWorker(hints.staff[0].pin));
  eq([x && x.code, e.fetches.length], ['nobiz', 0], 'без флага demo это облако: без кода компании вход не начинается');
}

/* ---------- 4. Облако: администратор ---------- */
{
  const e = makeEnv();
  const d = await e.Api.loginAdmin('owner', 'secret1');
  eq(d.biz, 'k7m2qd', 'ответ сервера возвращается как есть');
  eq(e.fetches[0].url, PROD + '/api', 'запрос на /api облака');
  eq(e.fetches[0].body, { action: 'adminLogin', login: 'owner', password: 'secret1' }, 'вход администратора без biz и без токена');
  eq(e.fetches[0].init.method, 'POST', 'POST');
  ok(!e.fetches[0].init.headers, 'без своих заголовков — простой запрос без CORS-preflight');
  eq([e.Api.biz(), e.store.get('smena.biz')], ['k7m2qd', 'k7m2qd'], 'код компании запомнен на устройстве');
  eq(e.Api.session(), { token: 'T-adm', role: 'admin', name: 'Администратор', where: 'cloud:k7m2qd' }, 'облачная сессия');
  eq(e.Api.mode(), 'cloud', 'режим облако');
  await e.Api.call('adminInit');
  eq(e.last().body, { action: 'adminInit', token: 'T-adm', biz: 'k7m2qd' }, 'call сам добавляет токен и biz');
  await e.Api.call('info', { biz: 'ABC-DEF' });
  eq(e.last().body.biz, 'abcdef', 'явный biz не перебивается и приводится к виду сервера');
  eq([e.Api.linkHash(), e.Api.workerLink()], ['#b=k7m2qd', SITE + '#b=k7m2qd'], 'ссылка для сотрудников с #b=');
  e.Api.saveSession({ token: 'T-new', role: 'admin', name: 'Администратор' });
  eq(e.Api.session().where, 'cloud:k7m2qd', 'новый токен после смены пароля остаётся в той же компании');
  e.Api.logout();
  eq([e.Api.session(), e.Api.biz(), e.Api.linkHash()], [null, 'k7m2qd', '#b=k7m2qd'], 'после выхода компания остаётся');

  const e2 = makeEnv();
  const x = await err(e2.Api.loginAdmin('owner', 'nope12'));
  eq([x && x.code, x && x.message, e2.authLost.length, e2.Api.biz(), e2.Api.session()], ['password', 'Неверный логин или пароль', 0, '', null], 'неверный пароль: ошибка, без «сессия потеряна»');
}
{
  // Старый start.js в облаке
  const e = makeEnv();
  const d = await e.Api.call('adminLogin', { login: 'owner', password: 'secret1' });
  e.Api.saveSession(d);
  eq([e.Api.session().where, e.Api.biz()], ['cloud:k7m2qd', 'k7m2qd'], 'старый вход call(adminLogin) + saveSession в облаке');
}
{
  // Из демо-входа сразу в облако
  const e = makeEnv();
  await e.Api.loginAdmin('demo', 'demo123');
  await e.Api.loginAdmin('owner', 'secret1');
  eq([e.Api.mode(), e.Api.session().where, e.fetches.length], ['cloud', 'cloud:k7m2qd', 1], 'вход владельца поверх демо уходит в облако');
}

/* ---------- 5. Облако: сотрудник ---------- */
{
  const e = makeEnv();
  const x = await err(e.Api.loginWorker('123456'));
  eq([x && x.code, e.fetches.length], ['nobiz', 0], 'без кода компании вход сотрудника не начинается');
  ok(x && /код компании/i.test(x.message), 'понятный текст про код компании', x && x.message);
  const y = await err(e.Api.call('info'));
  eq([y && y.code, e.fetches.length], ['nobiz', 0], 'info без кода компании — nobiz без сети');
  eq(e.Api.setBiz(' к7м-2qd '), 'k7m2qd', 'код с кириллицей, пробелами и дефисом');
  const info = await e.Api.call('info');
  eq([info.businessName, e.last().body], ['Пекарня «Тандыр»', { action: 'info', biz: 'k7m2qd' }], 'info с кодом компании');
  await e.Api.loginWorker('123456');
  eq(e.last().body, { action: 'login', pin: '123456', biz: 'k7m2qd' }, 'вход сотрудника: код и компания, без токена');
  eq(e.Api.session(), { token: 'T-w', role: 'worker', name: 'Айгерим', where: 'cloud:k7m2qd' }, 'сессия сотрудника');
  await e.Api.call('clockIn', { geo: null });
  eq(e.last().body, { action: 'clockIn', geo: null, token: 'T-w', biz: 'k7m2qd' }, 'действия сотрудника идут с токеном и biz');
  e.Api.logout();
  const d = await e.Api.call('login', { pin: '123456' });
  e.Api.saveSession(d);
  eq(e.Api.session().where, 'cloud:k7m2qd', 'старый вход call(login) + saveSession в облаке');
  e.Api.logout();
  const z = await err(e.Api.loginWorker('000000'));
  eq([z && z.code, e.authLost.length, e.Api.session()], ['pin', 0, null], 'неверный код сотрудника без «сессия потеряна»');

  const e2 = makeEnv({ storage: { 'smena.biz': 'zzzzzz' } });
  const n = await err(e2.Api.loginWorker('123456'));
  eq([n && n.code, n && n.message, e2.authLost.length, e2.Api.biz()], ['nobiz', 'Компания не найдена. Проверьте код компании.', 0, 'zzzzzz'], 'неизвестная компания: ошибка сервера, код без входа не забываем');
}

/* ---------- 6. Код компании ---------- */
{
  const e = makeEnv();
  for (const bad of ['abc', 'k7m2q0', 'k7m2qdx', 'k7m2ql', 'k7m2qi', '', null, undefined]) {
    const x = throws(() => e.Api.setBiz(bad));
    ok(x && x.code === 'nobiz' && /6 символов/.test(x.message), 'неверный код отклонён: ' + bad);
  }
  eq(e.Api.biz(), '', 'после неверных кодов компании нет');
  eq([e.Api.bizLabel('k7m2qd'), e.Api.bizLabel('K7M-2QD'), e.Api.bizLabel(), e.Api.bizLabel('')], ['K7M-2QD', 'K7M-2QD', '', ''], 'bizLabel');
  e.Api.setBiz('K7M2QD');
  eq([e.Api.biz(), e.Api.bizLabel()], ['k7m2qd', 'K7M-2QD'], 'bizLabel() — код устройства');
  await e.Api.loginWorker('123456');
  e.Api.setBiz('k7m-2qd');
  ok(!!e.Api.session(), 'тот же код — вход остаётся');
  e.Api.setBiz('abcdef');
  eq([e.Api.session(), e.store.has('smena.session')], [null, false], 'другая компания — прежний вход сброшен');
  e.Api.forgetBiz();
  eq([e.Api.biz(), e.store.has('smena.biz')], ['', false], 'forgetBiz забывает компанию');
  await e.Api.loginAdmin('demo', 'demo123');
  e.Api.setBiz('k7m2qd');
  e.Api.forgetBiz();
  eq([e.Api.mode(), !!e.Api.session()], ['demo', true], 'смена и сброс компании не трогают демо-вход');

  const e3 = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.session': session('cloud:k7m2qd') } });
  ok(!!e3.Api.session(), 'вход в компанию по ссылке действует');
  e3.Api.forgetBiz();
  eq([e3.hash(), e3.Api.session(), e3.Api.biz()], ['', null, ''], '«Другая компания?» убирает #b= и облачный вход');
}

/* ---------- 7. Ссылки #b= ---------- */
{
  const e = makeEnv({ url: SITE + '#b=K7M-2QD' });
  eq([e.Api.biz(), e.hash(), e.confirms.length], ['k7m2qd', '#b=K7M-2QD', 0], 'новое устройство запоминает компанию молча, ссылка остаётся в адресе');
  e.Api.keepLinkInAddress();
  eq(e.hash(), '#b=k7m2qd', 'keepLinkInAddress держит #b= в адресе');
  eq(makeEnv({ url: SITE + '#b=%D0%BA7%D0%BC2qd' }).Api.biz(), 'k7m2qd', 'код с кириллицей в ссылке');
}
{
  const e = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.biz': 'abcdef' } });
  eq([e.Api.biz(), e.confirms.length], ['k7m2qd', 0], 'без входа чужая ссылка просто меняет компанию');
}
{
  const st = { 'smena.biz': 'abcdef', 'smena.session': session('cloud:abcdef') };
  const no = makeEnv({ url: SITE + '#b=k7m2qd', storage: { ...st }, confirm: false });
  eq(no.confirms.length, 1, 'при входе в другую компанию — вопрос');
  ok(/Переключить на другую компанию\?/.test(no.confirms[0]) && /ABC-DEF/.test(no.confirms[0]) && /K7M-2QD/.test(no.confirms[0]), 'в вопросе обе компании', no.confirms[0]);
  eq([no.Api.biz(), !!no.Api.session(), no.hash()], ['abcdef', true, ''], 'без согласия ничего не меняется, хвост убран');
  const yes = makeEnv({ url: SITE + '#b=k7m2qd', storage: { ...st }, confirm: true });
  eq([yes.Api.biz(), yes.Api.session(), yes.store.has('smena.session'), yes.hash()], ['k7m2qd', null, false, '#b=k7m2qd'], 'с согласием — новая компания, вход сброшен');
}
{
  const e = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd') } });
  eq([e.confirms.length, !!e.Api.session(), e.hash()], [0, true, '#b=k7m2qd'], 'ссылка своей компании — без вопроса, вход остаётся');
}
{
  const e = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.session': session('demo') }, confirm: false });
  ok(e.confirms.length === 1 && /демо/.test(e.confirms[0]), 'из демо-входа — тоже вопрос', e.confirms);
  eq([e.Api.mode(), e.Api.biz(), e.hash()], ['demo', '', ''], 'без согласия демо остаётся');
}
for (const bad of ['abc', 'k7m2q0', 'k7m2qdd', '%E0%A4%A', '']) {
  const e = makeEnv({ url: SITE + '#b=' + bad, storage: { 'smena.session': session('demo') }, confirm: true });
  eq([e.Api.biz(), e.hash(), e.confirms.length, e.Api.mode()], ['', '', 0, 'demo'], 'неверный код в ссылке игнорируется: ' + JSON.stringify(bad));
}
{
  const no = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.api': SCRIPT }, confirm: false });
  ok(no.confirms.length === 1 && /Google-таблицы на облако/.test(no.confirms[0]), 'устройство с таблицей — вопрос', no.confirms);
  eq([no.Api.mode(), no.Api.biz(), no.hash()], ['google', '', ''], 'без согласия таблица остаётся');
  const yes = makeEnv({ url: SITE + '#b=k7m2qd', storage: { 'smena.api': SCRIPT, 'smena.session': session(SCRIPT) }, confirm: true });
  eq([yes.Api.mode(), yes.Api.biz(), yes.store.has('smena.api'), yes.Api.session()], ['cloud', 'k7m2qd', false, null], 'с согласием — облако, таблица отключена');
}
{
  const e = makeEnv({ url: SITE + '#b=k7m2qd', config: { apiUrl: SCRIPT }, confirm: true });
  eq([e.Api.mode(), e.Api.biz(), e.hash(), e.confirms.length], ['google', '', '', 0], 'сайт с зашитой таблицей ссылку #b= игнорирует');
}

/* ---------- 8. Ссылка для сотрудников ---------- */
{
  const e = makeEnv({ url: 'https://example.com/smena/index.html?x=1#/home', storage: { 'smena.biz': 'k7m2qd' } });
  eq(e.Api.workerLink(), 'https://example.com/smena/index.html#b=k7m2qd', 'облако: путь сайта сохраняется');
  eq(makeEnv({ storage: { 'smena.api': SCRIPT } }).Api.workerLink(), SITE + C_LINK, 'Google: #c=');
  eq(makeEnv({ config: { apiUrl: SCRIPT } }).Api.workerLink(), SITE + C_LINK, 'Google из SMENA_CONFIG: #c= как раньше');
  eq(makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('demo') } }).Api.workerLink(), SITE, 'демо: просто сайт');
}

/* ---------- 9. Адрес облака ---------- */
{
  const e = makeEnv({ url: 'http://localhost:8880/', storage: { 'smena.devApi': 'http://127.0.0.1:8787', 'smena.biz': 'k7m2qd' } });
  eq(e.Api.cloudApi(), 'http://127.0.0.1:8787', 'на localhost берём smena.devApi');
  await e.Api.call('info');
  eq(e.last().url, 'http://127.0.0.1:8787/api', 'запрос на локальный Worker');
  eq(makeEnv({ url: 'http://127.0.0.1:8880/', storage: { 'smena.devApi': 'http://127.0.0.1:8787/' } }).Api.cloudApi(), 'http://127.0.0.1:8787', 'на 127.0.0.1 тоже, слэш в конце не мешает');
  eq(makeEnv({ storage: { 'smena.devApi': 'http://127.0.0.1:8787' } }).Api.cloudApi(), PROD, 'на боевом сайте smena.devApi не действует');
  eq(makeEnv({ url: 'http://localhost.evil.example/', storage: { 'smena.devApi': 'http://127.0.0.1:8787' } }).Api.cloudApi(), PROD, 'похожий на localhost адрес не считается');
  eq(makeEnv({ url: 'http://localhost:8880/', storage: { 'smena.devApi': 'javascript:alert(1)' } }).Api.cloudApi(), PROD, 'мусор в smena.devApi игнорируется');
  eq(makeEnv({ url: 'http://localhost:8880/', config: { cloudApi: 'https://api.example.com/' }, storage: { 'smena.devApi': 'http://127.0.0.1:8787' } }).Api.cloudApi(), 'https://api.example.com', 'SMENA_CONFIG.cloudApi главнее');
  eq(makeEnv({ config: { cloudApi: 'https://api.example.com/api' } }).Api.cloudApi(), 'https://api.example.com', '/api не удваивается');
  const evil = makeEnv({ url: 'http://localhost:8880/?api=https://evil.example&cloudApi=https://evil.example#b=k7m2qd&api=https://evil.example&devApi=https://evil.example' });
  eq(evil.Api.cloudApi(), PROD, 'адрес сервера из адресной строки не читается');
  await evil.Api.call('info');
  eq(evil.last().url, PROD + '/api', 'запрос всё равно на боевой Worker');
}

/* ---------- 10. Google — как раньше ---------- */
{
  const e = makeEnv({ url: SITE + C_LINK, storage: { 'smena.session': session('demo') }, confirm: true });
  eq([e.Api.mode(), e.store.get('smena.api'), e.confirms.length, e.hash(), e.store.has('smena.session')], ['google', SCRIPT, 1, C_LINK, false], 'новое устройство по #c= подключается только с согласия, вход сброшен');
  ok(e.confirms[0].indexOf('Подключить это устройство к Google-таблице?') === 0 && /Облачный кабинет «Смены» по такой ссылке не открывается/.test(e.confirms[0]) && /…jkl12345/.test(e.confirms[0]) && /Текущий вход будет сброшен/.test(e.confirms[0]), 'в вопросе на новом устройстве — предупреждение про облако и ID скрипта', e.confirms[0]);
  eq(e.Api.scriptId(), '…jkl12345', 'scriptId');
  await e.Api.loginAdmin('admin', 'sheetpass');
  eq([e.last().url, e.last().body], [SCRIPT, { action: 'adminLogin', login: 'admin', password: 'sheetpass' }], 'вход администратора идёт в Apps Script без biz');
  eq(e.Api.session(), { token: 'G-adm', role: 'admin', name: 'Админ', where: SCRIPT }, 'сессия Google');
  await e.Api.call('adminInit');
  eq(e.last().body, { action: 'adminInit', token: 'G-adm' }, 'call в Google без biz');
  eq([e.Api.linkHash(), e.Api.workerLink()], [C_LINK, SITE + C_LINK], 'хвост и ссылка #c=');
  e.Api.logout();
  const demo = await err(e.Api.loginAdmin('demo', 'demo123'));
  eq([demo && demo.code, e.last().url, e.Api.mode()], ['auth', SCRIPT, 'google'], 'при таблице demo / demo123 идёт в таблицу');
  await e.Api.loginWorker('654321');
  eq([e.last().body, e.Api.session().where], [{ action: 'login', pin: '654321' }, SCRIPT], 'вход сотрудника в Google');
  e.Api.logout();
  const n = e.fetches.length;
  const dw = await err(e.Api.loginWorker('111111', { demo: true }));
  const rg = await err(e.Api.register({ businessName: 'Кафе', login: 'owner', password: 'secret1' }));
  const rc = await err(e.Api.recover({ login: 'owner', recoveryCode: 'x', newPassword: 'secret2' }));
  eq([dw && dw.code, rg && rg.code, rc && rc.code, e.fetches.length], ['google', 'google', 'google', n], 'при таблице демо-сотрудник, регистрация и восстановление не начинаются');
  // Старый start.js: Api.call('login') + Api.saveSession
  e.Api.saveSession(await e.Api.call('login', { pin: '654321' }));
  eq(e.Api.session().where, SCRIPT, 'старый вход call(login) + saveSession в Google');
  e.Api.disconnect();
  eq([e.Api.mode(), e.Api.session(), e.hash()], ['cloud', null, ''], 'отключили таблицу — облако, хвост убран');
}
{
  const no = makeEnv({ url: SITE + C_LINK, storage: { 'smena.api': SCRIPT2 }, confirm: false });
  ok(no.confirms.length === 1 && /другой Google-таблице/.test(no.confirms[0]), '#c= на устройстве с другой таблицей — вопрос, как раньше', no.confirms);
  eq([no.store.get('smena.api'), no.hash()], [SCRIPT2, ''], 'без согласия таблица прежняя, хвост убран');
  const same = makeEnv({ url: SITE + C_LINK, storage: { 'smena.api': SCRIPT, 'smena.session': session(SCRIPT) } });
  eq([same.confirms.length, !!same.Api.session()], [0, true], 'ссылка своей таблицы — без вопроса');
}
{
  const no = makeEnv({ url: SITE + C_LINK, storage: { 'smena.biz': 'k7m2qd' }, confirm: false });
  ok(no.confirms.length === 1 && /облако «Смены», компания K7M-2QD/.test(no.confirms[0]), '#c= на устройстве с компанией в облаке — вопрос', no.confirms);
  eq([no.Api.mode(), no.Api.biz(), no.hash()], ['cloud', 'k7m2qd', ''], 'без согласия остаётся облако');
  const yes = makeEnv({ url: SITE + C_LINK, storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd') }, confirm: true });
  eq([yes.Api.mode(), yes.store.has('smena.session'), yes.Api.biz()], ['google', false, 'k7m2qd'], 'с согласием — таблица, вход сброшен, код компании остаётся на потом');
}
{
  const e = makeEnv({ storage: { 'smena.api': SCRIPT }, fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
  const x = await err(e.Api.call('info'));
  eq([x && x.code, x && x.message], ['network', 'Нет связи с таблицей. Проверьте интернет и попробуйте ещё раз.'], 'тексты ошибок Google прежние');
  const c = makeEnv();
  const info = await c.Api.connect(SCRIPT);
  eq([info.businessName, c.Api.mode(), c.store.get('smena.api')], ['Кафе из таблицы', 'google', SCRIPT], 'connect как раньше');
  const bad = await err(c.Api.connect('https://example.com'));
  ok(bad && /script\.google\.com/.test(bad.message), 'connect проверяет адрес');
}

/* ---------- 11. «Сессия потеряна» ---------- */
{
  const e = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd', 'T-expired') } });
  const x = await err(e.Api.call('me'));
  eq([x && x.code, e.authLost], ['auth', ['auth']], 'облако: отказ по токену сессии → onAuthLost');
  const e2 = makeEnv({ storage: { 'smena.biz': 'zzzzzz', 'smena.session': session('cloud:zzzzzz', 'T-x') } });
  const y = await err(e2.Api.call('me'));
  eq([y && y.code, e2.authLost, e2.Api.biz(), e2.store.has('smena.session')], ['nobiz', ['nobiz'], '', false], 'кабинет удалён: onAuthLost, компания и вход забыты');
  eq(y && y.message, 'Кабинет компании удалён или больше недоступен. Обратитесь к администратору.', 'кабинет удалён: сотруднику — не «проверьте код компании», а что кабинета больше нет');
  const e2a = makeEnv({ storage: { 'smena.biz': 'zzzzzz', 'smena.session': session('cloud:zzzzzz', 'T-x', 'admin') } });
  const ya = await err(e2a.Api.call('adminInit'));
  eq([ya && ya.code, ya && ya.message], ['nobiz', 'Кабинет компании удалён или больше недоступен.'], 'кабинет удалён: администратору — без «обратитесь к администратору»');
  const e3 = makeEnv({ storage: { 'smena.session': session('demo', 'broken-token') } });
  const z = await err(e3.Api.call('adminInit'));
  eq([z && z.code, e3.authLost], ['auth', ['auth']], 'демо: отказ по токену → onAuthLost');
  const e4 = makeEnv({ storage: { 'smena.biz': 'k7m2qd' } });
  await err(e4.Api.loginWorker('000000'));
  await err(e4.Api.loginAdmin('owner', 'bad123'));
  await err(e4.Api.call('login', { pin: '000000' }));
  await err(e4.Api.recover({ login: 'owner', recoveryCode: 'NOPE', newPassword: 'secret2' }));
  eq(e4.authLost, [], 'ошибки на странице входа не считаются потерей сессии');
}

/* ---------- 12. Ошибки сети в облаке ---------- */
{
  const cases = [
    [() => Promise.reject(new TypeError('Failed to fetch')), 'network', 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.'],
    [() => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'network', 'Сервер долго не отвечает. Попробуйте ещё раз.'],
    [() => respond('<html>oops</html>'), 'network', 'Сервер ответил не так, как ждали. Попробуйте ещё раз через минуту.'],
    [() => respond('{}', 500), 'network', 'Сервер ответил ошибкой 500'],
    [() => respond('{}', 413), 'bad', 'Слишком много данных в одном запросе. Сократите текст и попробуйте ещё раз.']
  ];
  for (const [fetch, code, message] of cases) {
    const e = makeEnv({ fetch, storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd') } });
    const x = await err(e.Api.call('me'));
    eq([x && x.code, x && x.message, e.authLost.length], [code, message, 0], 'облако: ' + message);
  }
}

/* ---------- 13. Регистрация и восстановление ---------- */
{
  const e = makeEnv({ storage: { 'smena.session': session('demo') } });
  const d = await e.Api.register({ businessName: 'Пекарня «Тандыр»', login: 'owner', password: 'secret1', tzOffset: '300' });
  eq(e.last().body, { action: 'register', businessName: 'Пекарня «Тандыр»', login: 'owner', password: 'secret1', tzOffset: 300 }, 'регистрация: поля и часовой пояс числом');
  eq([d.recoveryCode, e.Api.biz(), e.Api.mode(), e.Api.session()], ['ABCD-EFGH-JKMN', 'k7m2qd', 'cloud', { token: 'T-reg', role: 'admin', name: 'Администратор', where: 'cloud:k7m2qd' }], 'после регистрации — вход в новую компанию (и из демо тоже)');
  const e2 = makeEnv({ storage: { 'smena.biz': 'abcdef', 'smena.session': session('cloud:abcdef') } });
  await e2.Api.register({ businessName: 'Пекарня', login: 'owner', password: 'secret1' });
  ok(!('tzOffset' in e2.last().body), 'без часового пояса поле не отправляется (сервер подставит +6)');
  eq([e2.Api.biz(), e2.Api.session().where], ['k7m2qd', 'cloud:k7m2qd'], 'регистрация на устройстве с другой компанией');
  const e3 = makeEnv();
  const r = await e3.Api.recover({ login: 'owner', recoveryCode: 'ABCD-EFGH-JKMN', newPassword: 'secret2' });
  eq(e3.last().body, { action: 'recover', login: 'owner', recoveryCode: 'ABCDEFGHJKMN', newPassword: 'secret2' }, 'восстановление: поля, код без дефисов');
  eq([r.recoveryCode, e3.Api.session().token, e3.Api.biz()], ['WXYZ-2345-6789', 'T-rec', 'k7m2qd'], 'восстановление: вход и новый код');
  const e4 = makeEnv();
  const x = await err(e4.Api.recover({ login: 'owner', recoveryCode: 'NOPE', newPassword: 'secret2' }));
  eq([x && x.code, e4.Api.session(), e4.Api.biz()], ['password', null, ''], 'неверный код восстановления — без входа');
}

/* ---------- 14. Удаление кабинета, сброс демо ---------- */
{
  const e = makeEnv({ url: SITE + '#b=k7m2qd' });
  await e.Api.loginAdmin('owner', 'secret1');
  await e.Api.call('deleteBusiness', { password: 'secret1', confirm: 'Пекарня «Тандыр»' });
  eq(e.last().body, { action: 'deleteBusiness', password: 'secret1', confirm: 'Пекарня «Тандыр»', token: 'T-adm', biz: 'k7m2qd' }, 'удаление кабинета: токен и biz');
  eq([e.Api.biz(), e.Api.session(), e.Api.linkHash(), e.hash()], ['', null, '', ''], 'после удаления устройство забывает компанию и вход');
}
{
  const e = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd') } });
  e.Api.demoHints();
  e.Api.resetDemo();
  ok(!!e.Api.session(), 'сброс демо не трогает облачный вход');
  const d = makeEnv();
  await d.Api.loginAdmin('demo', 'demo123');
  d.Api.resetDemo();
  eq([d.Api.session(), d.Api.mode(), d.store.has('smena.demo.v2')], [null, 'cloud', false], 'сброс демо: данные стёрты, демо-вход закрыт');
}

/* ---------- 15. Подмена ссылок и адресов ---------- */
const BIZ_RE = /^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/;
for (const raw of ['../', '..%2F..%2Fk7m2qd', 'k7m2qd/../x', 'k7m2qd%00', '%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E', 'k7m2qd%2F', 'k7m%3F2qd',
  'javascript:alert(1)', 'https://evil.example', '%', '%%', 'k7m2q%', 'k7m2qd' + 'x'.repeat(5000), 'ыыыыыы', 'k7m 2q d d']) {
  const e = makeEnv({ url: SITE + '#b=' + raw, storage: { 'smena.biz': 'abcdef' }, confirm: true });
  eq([e.Api.biz(), e.hash(), e.confirms.length], ['abcdef', '', 0], 'мусор в #b= не меняет компанию и убирается из адреса: ' + raw.slice(0, 40));
}
{
  const e = makeEnv({ url: SITE + '#b=K7M-2QD' });
  eq(e.Api.biz(), 'k7m2qd', '#b= с заглавными и дефисом');
  eq(makeEnv({ url: SITE + '#b=k7m%E2%80%912qd' }).Api.biz(), 'k7m2qd', '#b= с неразрывным дефисом');
  eq(makeEnv({ url: SITE + '#b=%20K7M%202QD%20' }).Api.biz(), 'k7m2qd', '#b= с пробелами');
  eq(makeEnv({ url: SITE + '#/admin&b=k7m2qd' }).Api.biz(), 'k7m2qd', '#b= после другого хвоста');
  eq(makeEnv({ url: SITE + '#b=k7m2qd&b=abcdef' }).Api.biz(), 'k7m2qd', 'два #b= — берётся первый');
  eq(makeEnv({ url: SITE + '#xb=k7m2qd' }).Api.biz(), '', 'xb= — не ссылка на компанию');
  eq([e.Api.bizLabel('<img src=x>'), e.Api.bizLabel('k7m"2q'), e.Api.bizLabel('k7m2')], ['IMGSRCX', 'K7M2Q', 'K7M2'], 'bizLabel не пропускает разметку из чужого ввода');
}
{
  // В адресе и #c=, и #b=: главнее таблица (как раньше), код компании из той же ссылки не подхватывается
  const fresh = makeEnv({ url: SITE + C_LINK + '&b=k7m2qd', confirm: true });
  eq([fresh.Api.mode(), fresh.Api.apiUrl(), fresh.Api.biz(), fresh.confirms.length], ['google', SCRIPT, '', 1], '#c= и #b= на новом устройстве: с согласия — таблица, как раньше');
  const fresh2 = makeEnv({ url: SITE + '#b=k7m2qd&' + C_LINK.slice(1), confirm: true });
  eq([fresh2.Api.mode(), fresh2.Api.biz()], ['google', ''], '#b= перед #c=: тоже таблица');
  const bound = makeEnv({ url: SITE + C_LINK + '&b=abcdef', storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd', 'T-adm', 'admin') }, confirm: false });
  eq([bound.confirms.length, bound.Api.mode(), bound.Api.biz(), !!bound.Api.session(), bound.hash()], [1, 'cloud', 'k7m2qd', true, ''], '#c= и #b= на устройстве с компанией: без согласия ничего не меняется');
  await bound.Api.loginAdmin('owner', 'secret1');
  eq(bound.last().url, PROD + '/api', 'после отказа пароль уходит только на боевой Worker');
  const badC = makeEnv({ url: SITE + '#c=' + b64url('https://script.google.com.evil.example/macros/s/AKfycbxTESTscriptIDabcdefghijkl12345/exec') + '&b=k7m2qd' });
  eq([badC.Api.mode(), badC.Api.apiUrl(), badC.hash()], ['cloud', '', ''], 'поддельный адрес в #c= отклонён');
  for (const u of ['https://evil.example/macros/s/AKfycbxTESTscriptIDabcdefghijkl12345/exec', 'http://script.google.com/macros/s/AKfycbxTESTscriptIDabcdefghijkl12345/exec',
    SCRIPT + '?x=https://evil.example', SCRIPT + '#x', 'https://script.google.com/macros/s/AKfycbxTESTscriptIDabcdefghijkl12345/exec/../../evil']) {
    const x = makeEnv({ url: SITE + '#c=' + b64url(u) });
    eq([x.Api.mode(), x.Api.apiUrl()], ['cloud', ''], 'чужой адрес в #c= не принимается: ' + u.slice(0, 60));
  }
}
{
  // Куда уходит пароль: только на боевой Worker, в зашитый SMENA_CONFIG.cloudApi или в принятую таблицу
  const evilUrl = 'http://localhost:8880/?api=https://evil.example&cloudApi=https://evil.example&devApi=https://evil.example#b=k7m2qd&api=https%3A%2F%2Fevil.example&cloudApi=https://evil.example';
  const e = makeEnv({ url: evilUrl });
  await e.Api.loginAdmin('owner', 'secret1');
  await err(e.Api.register({ businessName: 'Кафе', login: 'owner2', password: 'secret1' }));
  await err(e.Api.recover({ login: 'owner', recoveryCode: 'ABCD-EFGH-JKMN', newPassword: 'secret2' }));
  await e.Api.call('changeCredentials', { oldPassword: 'secret2', newPassword: 'secret3' });
  await e.Api.call('deleteBusiness', { password: 'secret3', confirm: 'Пекарня «Тандыр»' });
  eq([...new Set(e.fetches.map((f) => f.url))], [PROD + '/api'], 'все запросы с паролем — только на боевой Worker');
  ok(e.fetches.every((f) => f.init.redirect === 'error' && f.init.credentials === 'omit'), 'облако: без перехода по редиректам и без cookie', e.fetches.map((f) => [f.init.redirect, f.init.credentials]));
  ok(e.fetches.every((f) => !f.init.headers), 'облако: простой запрос без своих заголовков');
  const g = makeEnv({ url: SITE + C_LINK, confirm: true });
  await g.Api.loginAdmin('admin', 'sheetpass');
  eq([g.last().url, g.last().init.redirect], [SCRIPT, 'follow'], 'Google: редиректы Apps Script разрешены, как раньше');
}
{
  // smena.devApi — только на localhost/127.0.0.1 и только адрес http(s)
  const dev = (url, v) => makeEnv({ url, storage: { 'smena.devApi': v } }).Api.cloudApi();
  eq(dev('https://smena-grafik.netlify.app/', 'https://evil.example'), PROD, 'боевой сайт: devApi игнорируется');
  eq(dev('https://abc--smena-grafik.netlify.app/', 'http://127.0.0.1:8787'), PROD, 'адрес деплоя: devApi игнорируется');
  eq(dev('http://localhost.:8880/', 'http://127.0.0.1:8787'), PROD, 'localhost. с точкой — не локальный');
  eq(dev('http://sub.localhost:8880/', 'http://127.0.0.1:8787'), PROD, 'поддомен localhost — не локальный');
  eq(dev('http://127.0.0.1.nip.io/', 'http://127.0.0.1:8787'), PROD, '127.0.0.1.nip.io — не локальный');
  eq(dev('http://[::1]:8880/', 'http://127.0.0.1:8787'), PROD, '[::1] не в списке — боевой Worker');
  eq(dev('file:///C:/smena/index.html', 'http://127.0.0.1:8787'), PROD, 'файл с диска — боевой Worker');
  for (const v of ['//evil.example', 'ftp://evil.example', 'http://', 'http:// evil', 'data:text/plain,x', ' ', 'null']) {
    eq(dev('http://localhost:8880/', v), PROD, 'мусор в devApi: ' + JSON.stringify(v));
  }
  eq(dev('http://localhost:8880/', 'http://127.0.0.1:8787/api/'), 'http://127.0.0.1:8787', 'devApi с /api/ не удваивает путь');
  eq(makeEnv({ config: { cloudApi: { toString: () => 'https://evil.example' } } }).Api.cloudApi(), PROD, 'SMENA_CONFIG.cloudApi не строка — не берём');
  eq(makeEnv({ config: { cloudApi: 'javascript:alert(1)' } }).Api.cloudApi(), PROD, 'SMENA_CONFIG.cloudApi не http(s) — не берём');
  const blocked = makeEnv({ url: 'http://localhost:8880/', storageFail: 'access' });
  eq(blocked.Api.cloudApi(), PROD, 'без хранилища на localhost — боевой Worker');
}

/* ---------- 16. Хранилище браузера недоступно ---------- */
for (const fail of ['all', 'access']) {
  const e = makeEnv({ storageFail: fail, url: SITE + '#b=k7m2qd' });
  eq([e.Api.mode(), e.Api.biz(), e.Api.session()], ['cloud', 'k7m2qd', null], fail + ': ссылка #b= работает без хранилища');
  await e.Api.loginWorker('123456');
  eq(e.Api.session(), { token: 'T-w', role: 'worker', name: 'Айгерим', where: 'cloud:k7m2qd' }, fail + ': вход сотрудника держится в памяти страницы');
  await e.Api.call('clockIn', {});
  eq(e.last().body, { action: 'clockIn', token: 'T-w', biz: 'k7m2qd' }, fail + ': следующие запросы идут с токеном');
  e.Api.logout();
  eq(e.Api.session(), null, fail + ': выход');
  e.Api.forgetBiz();
  e.Api.setBiz('abcdef');
  eq(e.Api.biz(), 'abcdef', fail + ': setBiz без хранилища');
  await e.Api.loginAdmin('demo', 'demo123');
  eq([e.Api.mode(), e.Api.session() && e.Api.session().where], ['demo', 'demo'], fail + ': демо без хранилища');
  const init = await e.Api.call('adminInit');
  ok(init.staff.length === 6, fail + ': демо-админка без хранилища');
  e.Api.logout();
  await e.Api.loginAdmin('owner', 'secret1');
  eq([e.Api.mode(), e.Api.biz(), e.Api.session().where], ['cloud', 'k7m2qd', 'cloud:k7m2qd'], fail + ': облачный вход владельца без хранилища');
}
{
  // Запись бросает (переполнено), а чтение отдаёт старое: новое значение не должно теряться
  const e = makeEnv({ storageFail: 'write', storage: { 'smena.biz': 'abcdef', 'smena.session': session('cloud:abcdef', 'T-old', 'worker') } });
  eq(e.Api.session().token, 'T-old', 'write: старый вход читается');
  e.Api.setBiz('k7m2qd');
  eq([e.Api.biz(), e.Api.session()], ['k7m2qd', null], 'write: новая компания не откатывается к старой, чужой вход не действует');
  await e.Api.loginWorker('123456');
  eq([e.Api.session() && e.Api.session().token, e.last().body.biz], ['T-w', 'k7m2qd'], 'write: новый вход не подменяется старым');
  e.Api.logout();
  eq(e.Api.session(), null, 'write: выход');
}

/* ---------- 17. Чужая сессия и чужая компания ---------- */
{
  const e = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd', 'T-adm', 'admin') } });
  await e.Api.call('info', { biz: 'abcdef' });
  eq(e.last().body, { action: 'info', biz: 'abcdef' }, 'запрос в другую компанию — без токена своей сессии');
  await e.Api.call('info');
  eq(e.last().body, { action: 'info', token: 'T-adm', biz: 'k7m2qd' }, 'в свою — с токеном');
  const x = await err(e.Api.call('info', { biz: 'ABC' }));
  eq([x && x.code, e.fetches.length], ['nobiz', 2], 'неверный явный код компании — без сети');
  const s = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:abcdef', 'T-other') } });
  await s.Api.call('info');
  eq([s.Api.session(), s.last().body.token], [null, undefined], 'сессия другой компании не действует и не уходит на сервер');
  const n = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd', 'T-adm', 'admin') } });
  const y = await err(n.Api.call('info', { biz: 'zzzzzz' }));
  eq([y && y.code, n.authLost, n.Api.biz(), !!n.Api.session()], ['nobiz', [], 'k7m2qd', true], 'nobiz чужой компании не выкидывает из своей');
}
{
  // Ответ входа без кода компании или с мусором вместо кода — вход не сохраняется полусломанным
  for (const login of ['nobizowner', 'evilbiz']) {
    const e = makeEnv({ storage: { 'smena.biz': 'abcdef' } });
    const x = await err(e.Api.loginAdmin(login, 'secret1'));
    eq([x && x.code, e.Api.session(), e.Api.biz(), e.store.has('smena.session')], ['server', null, 'abcdef', false], 'вход без верного кода компании в ответе: ' + login);
  }
}

/* ---------- 18. Коды ошибок для экрана ---------- */
{
  const e = makeEnv();
  const t = await err(e.Api.register({ businessName: 'Кафе', login: 'taken', password: 'secret1' }));
  const l = await err(e.Api.register({ businessName: 'Кафе', login: 'flood', password: 'secret1' }));
  const a = await err(e.Api.loginAdmin('limited', 'secret1'));
  eq([t && t.code, t && t.message, l && l.code, a && a.code, e.authLost, e.Api.session()],
    ['taken', 'Этот логин уже занят', 'limit', 'limit', [], null], 'taken и limit доходят до экрана как есть');
  const nz = await err(e.Api.register({ businessName: 'Кафе', login: 'owner', password: 'secret1', tzOffset: 'abc' }));
  ok(!nz && !('tzOffset' in e.last().body), 'нечисловой часовой пояс не отправляется', e.last().body);
  const w = makeEnv({ storage: { 'smena.biz': 'k7m2qd' } });
  const z = await err(w.Api.loginWorker('999999'));
  eq([z && z.code, w.authLost], ['auth', []], "'auth' на входе (без токена) — не «сессия потеряна»");
  const odd = [
    [() => respond('null'), 'server'],
    [() => respond('[]'), 'server'],
    [() => respond({ ok: false }), 'server'],
    [() => respond({ ok: false, error: 'Сломалось', code: 'server' }), 'server'],
    [() => respond('{}', 429), 'network'],
    [() => respond('', 502), 'network']
  ];
  for (const [fetch, code] of odd) {
    const x = makeEnv({ fetch, storage: { 'smena.biz': 'k7m2qd' } });
    const r = await err(x.Api.call('info'));
    ok(r && r.code === code && typeof r.message === 'string' && r.message.length > 0, 'странный ответ сервера → код ' + code, r && [r.code, r.message]);
  }
}
{
  // setBiz на другую компанию убирает из адреса устаревшую ссылку #b=, иначе после перезагрузки она вернёт прежнюю
  const e = makeEnv({ url: SITE + '#b=abcdef' });
  e.Api.setBiz('k7m2qd');
  eq([e.Api.biz(), e.hash()], ['k7m2qd', ''], 'setBiz убирает чужой #b= из адреса');
  const same = makeEnv({ url: SITE + '#b=K7M-2QD' });
  same.Api.setBiz('k7m2qd');
  eq(same.hash(), '#b=K7M-2QD', 'setBiz той же компании адрес не трогает');
}

/* ---------- 19. Ссылка #c= на новом устройстве (без согласия ничего не меняется) ---------- */
{
  const no = makeEnv({ url: SITE + C_LINK, confirm: false });
  eq([no.confirms.length, no.Api.mode(), no.Api.apiUrl(), no.store.has('smena.api'), no.hash()], [1, 'cloud', '', false, ''], 'новое устройство: отказ от #c= — облако, ссылка убрана из адреса');
  ok(!/Сейчас:/.test(no.confirms[0]) && !/Текущий вход/.test(no.confirms[0]), 'на чистом устройстве в вопросе нет «Сейчас» и «вход будет сброшен»', no.confirms[0]);
  await no.Api.loginAdmin('owner', 'secret1');
  eq(no.last().url, PROD + '/api', 'после отказа пароль уходит только на боевой Worker, не в скрипт из ссылки');
  for (const fail of ['all', 'access']) {
    const m = makeEnv({ url: SITE + C_LINK, storageFail: fail, confirm: false });
    eq([m.confirms.length, m.Api.mode()], [1, 'cloud'], fail + ': без хранилища #c= тоже только с согласия');
  }
}

/* ---------- 20. Исчерпан лимит сервиса (code 'quota') ---------- */
{
  const QUOTA = 'Сервис временно перегружен. Попробуйте позже — лимит обновляется в 06:00 по Бишкеку.';
  const e = makeEnv({ fetch: () => respond(badR(QUOTA, 'quota')), storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd') } });
  const x = await err(e.Api.call('clockIn', {}));
  eq([x && x.code, x && x.message, e.fetches.length, e.authLost.length, !!e.Api.session(), e.Api.biz()], ['quota', QUOTA, 1, 0, true, 'k7m2qd'], 'quota: текст сервера как есть, без повтора, вход и компания остаются');
  ok(x && !/связ|интернет/i.test(x.message), 'quota — не «нет связи»', x && x.message);
  const bare = makeEnv({ fetch: () => respond({ ok: false, code: 'quota' }), storage: { 'smena.biz': 'k7m2qd' } });
  const y = await err(bare.Api.call('info'));
  eq([y && y.code, y && y.message, bare.fetches.length], ['quota', QUOTA, 1], 'quota без текста — свой текст про лимит, тоже без повтора');
  const w = makeEnv({ fetch: () => respond(badR(QUOTA, 'quota')), storage: { 'smena.biz': 'k7m2qd' } });
  const z = await err(w.Api.loginWorker('123456'));
  eq([z && z.code, w.fetches.length, w.Api.session()], ['quota', 1, null], 'quota на входе сотрудника: без повтора и без входа');
}

/* ---------- 21. Долгие паузы — в часах, а не в минутах ---------- */
{
  const said = async (code, error) => {
    const e = makeEnv({ fetch: () => respond(badR(error, code)), storage: { 'smena.biz': 'k7m2qd' } });
    const x = await err(e.Api.call('info'));
    return x && x.message;
  };
  eq(await said('throttle', 'Слишком много неверных попыток. Попробуйте через 1385 мин.'), 'Слишком много неверных попыток. Попробуйте через ~23 ч.', 'throttle: 1385 мин. → ~23 ч. (точка на месте)');
  eq(await said('limit', 'Слишком много неверных попыток. Попробуйте через 91 мин.'), 'Слишком много неверных попыток. Попробуйте через ~2 ч.', 'limit: 91 мин. → ~2 ч.');
  eq(await said('limit', 'Попробуйте через 120 мин'), 'Попробуйте через ~2 ч', 'без точки в исходном тексте — без точки и в ответе');
  eq(await said('limit', 'Слишком много неверных кодов с этой сети. Попробуйте через 12 мин.'), 'Слишком много неверных кодов с этой сети. Попробуйте через 12 мин.', 'короткая пауза остаётся в минутах');
  eq(await said('throttle', 'Попробуйте через 90 мин.'), 'Попробуйте через 90 мин.', '90 мин. — ещё минуты');
  eq(await said('bad', 'Смена через 200 мин.'), 'Смена через 200 мин.', 'другие ошибки не переписываются');
  const demo = makeEnv();
  for (let i = 0; i < 12; i++) await err(demo.Api.loginAdmin('demo', 'wrong' + i));
  const t = await err(demo.Api.loginAdmin('demo', 'wrong-last'));
  ok(t && t.code === 'throttle' && /через \d+ мин\./.test(t.message), 'пауза ядра на 10 минут — по-прежнему в минутах', t && t.message);
}

/* ---------- 22. Код восстановления: кириллица-двойник, чужие знаки ---------- */
{
  const e = makeEnv();
  eq(e.Api.normRecovery('нкмр-7атe-х3с2'), 'HKMP7ATEX3C2', 'кириллица-двойник читается как латиница (строчные тоже)');
  eq(e.Api.normRecovery(' ВЕЁК МНОР СТУХ '), 'BEEKMHOPCTYX', 'все двойники: В Е Ё К М Н О Р С Т У Х');
  eq(e.Api.normRecovery('abcd‑efgh–jkmn'), 'ABCDEFGHJKMN', 'неразрывный дефис и тире не мешают');
  eq([e.Api.recoveryHasJunk('ABCD-EFGH-JKMN'), e.Api.recoveryHasJunk('нкмр 7атe х3с2'), e.Api.recoveryHasJunk('ABCD-EFGH-JKMД'), e.Api.recoveryHasJunk('ABCD_EFGH.JKMN')],
    [false, false, true, true], 'чужие знаки (Д, _, .) замечаем, двойники и разделители — нет');
  await e.Api.recover({ login: 'owner', recoveryCode: 'АВСD-ЕFGН-JКМN', newPassword: 'secret2' });
  eq(e.last().body.recoveryCode, 'ABCDEFGHJKMN', 'recover отправляет код латиницей без дефисов');
  eq(e.Api.session().token, 'T-rec', 'код с кириллицей-двойником принят');
}

/* ---------- 23. Сброс блокировки входа в облаке — с текущим паролем ---------- */
{
  const e = makeEnv({ storage: { 'smena.biz': 'k7m2qd', 'smena.session': session('cloud:k7m2qd', 'T-adm', 'admin') } });
  const x = await err(e.Api.call('resetLoginLocks', { password: 'nope12' }));
  eq([x && x.code, e.authLost.length, !!e.Api.session()], ['password', 0, true], 'неверный пароль при сбросе: ошибка у поля, из кабинета не выкидывает');
  await e.Api.call('resetLoginLocks', { password: 'secret1' });
  eq(e.last().body, { action: 'resetLoginLocks', password: 'secret1', token: 'T-adm', biz: 'k7m2qd' }, 'resetLoginLocks: пароль, токен и biz');
  const d = makeEnv();
  await d.Api.loginAdmin('demo', 'demo123');
  const r = await d.Api.call('resetLoginLocks');
  ok(r && d.fetches.length === 0, 'в демо сброс — как раньше, без пароля и без сети');
}

/* ---------- 24. Ссылка, вставленная в открытую вкладку (Api.readLink) ---------- */
{
  const e = makeEnv();
  eq(e.Api.biz(), '', 'открыта стартовая без компании');
  e.Api.readLink();
  eq(e.Api.biz(), '', 'без хвоста readLink ничего не меняет');
  // адрес поменялся без перезагрузки (hashchange): вставили ссылку компании
  e.setHash('#b=K7M-2QD');
  e.Api.readLink();
  eq([e.Api.biz(), e.confirms.length], ['k7m2qd', 0], 'readLink подхватывает #b=, вставленный в открытую вкладку');
  e.setHash(C_LINK);
  e.Api.readLink();
  eq([e.confirms.length, e.Api.mode(), e.hash()], [1, 'cloud', ''], 'вставленный #c= — тоже только с согласия');
}

/* ---------- 25. Сборка выкладки не удаляет чужие папки (scripts/build-publish.mjs) ---------- */
{
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const script = path.join(here, 'build-publish.mjs');
  const root = path.resolve(here, '..');
  // checkOnly: скрипт только проверяет путь (SMENA_PUBLISH_CHECK_ONLY=1) — опасные пути проверяем так,
  // чтобы даже сломанная защита ничего не удалила
  const run = (target, checkOnly) => spawnSync(process.execPath, [script, target], {
    cwd: root, encoding: 'utf8', env: Object.assign({}, process.env, { SMENA_PUBLISH_CHECK_ONLY: checkOnly ? '1' : '' })
  });
  const rootFiles = () => fs.readdirSync(root).sort().join('|');
  const before = rootFiles();
  for (const [target, name] of [['..', 'папка выше проекта'], [root, 'сама папка проекта'], [path.parse(root).root, 'корень диска'],
    [os.homedir(), 'домашняя папка'], [os.tmpdir(), 'TEMP целиком'], [path.join(os.homedir(), 'Desktop'), 'рабочий стол'], [path.join(root, 'publish'), 'папка внутри проекта']]) {
    const r = run(target, true);
    ok(r.status === 1 && r.stderr.trim().length > 0, 'build-publish отказывается: ' + name, [r.status, r.stderr.trim().slice(0, 80)]);
  }
  eq(rootFiles(), before, 'после отказов в папке проекта ничего не пропало');
  // Временные папки теста — в SMENA_TEST_TMP, если задана, иначе во временной папке системы
  const box = fs.mkdtempSync(path.join(process.env.SMENA_TEST_TMP || os.tmpdir(), 'smena-test-publish-'));
  try {
    const probe = path.join(box, 'probe', 'deep');
    const rp = run(probe, true);
    ok(rp.status === 0 && !fs.existsSync(path.join(box, 'probe')), 'проверка пути без сборки: подходящий путь — успех, ничего не создано', [rp.status, rp.stderr.trim().slice(0, 80)]);
    const foreign = path.join(box, 'foreign');
    fs.mkdirSync(foreign);
    fs.writeFileSync(path.join(foreign, 'keep.txt'), 'чужой файл');
    const r1 = run(foreign);
    ok(r1.status === 1 && fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8') === 'чужой файл' && fs.readdirSync(foreign).length === 1, 'непустая папка без метки: ошибка, файл на месте', [r1.status, r1.stderr.trim().slice(0, 80)]);
    const empty = path.join(box, 'empty');
    fs.mkdirSync(empty);
    const r2 = run(empty);
    ok(r2.status === 0 && fs.existsSync(path.join(empty, '.smena-publish')) && fs.existsSync(path.join(empty, 'index.html')) && fs.existsSync(path.join(empty, 'js', 'vendor', 'qrcode', 'qrcode.min.js')), 'пустая папка: сборка с меткой и своей копией QR', [r2.status, r2.stderr]);
    fs.writeFileSync(path.join(empty, 'old-build.txt'), 'от прошлой сборки');
    const rc = run(empty, true);
    ok(rc.status === 0 && fs.existsSync(path.join(empty, 'old-build.txt')), 'проверка пути без сборки: папку с меткой не трогает', [rc.status, rc.stderr.trim().slice(0, 80)]);
    const r3 = run(empty);
    ok(r3.status === 0 && !fs.existsSync(path.join(empty, 'old-build.txt')) && fs.existsSync(path.join(empty, '.smena-publish')), 'папка с меткой: прежняя сборка заменяется', [r3.status, r3.stderr]);
    const fresh = path.join(box, 'new', 'deep');
    const r4 = run(fresh);
    ok(r4.status === 0 && fs.existsSync(path.join(fresh, 'index.html')), 'новая папка создаётся', [r4.status, r4.stderr]);
    const html = fs.readFileSync(path.join(fresh, 'index.html'), 'utf8');
    ok(!/<script[^>]+src="(https?:)?\/\//.test(html) && html.indexOf('src="js/vendor/qrcode/qrcode.min.js"') >= 0, 'в выкладке нет сторонних скриптов, QR — своя копия');
  } finally {
    // Убираем только свою временную папку теста
    fs.rmSync(box, { recursive: true, force: true });
  }
}

console.log(`\nAPI: пройдено ${passed}, ошибок ${failed}`);
process.exit(failed ? 1 : 0);
