/*
 * «Смена» — связь с данными. Три режима:
 * - облако (по умолчанию): POST text/plain на Worker «Смены» (Cloudflare), у каждой компании свой код из 6 символов;
 * - Google: POST text/plain на веб-приложение Apps Script владельца (без CORS-preflight);
 * - демо: ядро SmenaCore работает прямо в браузере, данные — в localStorage. Включается только явным входом.
 */
var Api = (function () {
  'use strict';
  var U = SmenaCore.util;
  var LS_URL = 'smena.api';
  var LS_SESSION = 'smena.session';
  var LS_BIZ = 'smena.biz';
  var LS_DEV_API = 'smena.devApi';
  var DEMO_KEY = 'smena.demo.v2';
  var DEMO_LOGIN = 'demo';
  var DEMO_PASSWORD = 'demo123';
  var CLOUD_API = 'https://smena-api.smena-dc4.workers.dev';
  // Действия входа идут без токена сессии, а куда (демо, таблица, облако) — решает сам вход
  var AUTH_ACTIONS = { login: 1, adminLogin: 1, register: 1, recover: 1 };
  // В облаке без кода компании можно только создать кабинет и войти администратором: компанию найдёт сервер
  var NO_BIZ_ACTIONS = { adminLogin: 1, register: 1, recover: 1 };
  // Кириллица, похожая на латиницу: код читают с экрана и набирают на русской раскладке («К7М-2QD»)
  var LOOKALIKE = { 'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x' };
  // То же для кода восстановления (как на сервере): сначала заглавные, потом кириллица → латиница
  var RECOVERY_LOOKALIKE = { 'А': 'A', 'В': 'B', 'Е': 'E', 'Ё': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X' };
  var TEXTS = {
    google: {
      status: 'Таблица ответила ошибкой ',
      parse: 'Таблица ответила не так, как ждали. Проверьте, что веб-приложение развёрнуто с доступом «Все».',
      timeout: 'Таблица долго не отвечает. Попробуйте ещё раз.',
      offline: 'Нет связи с таблицей. Проверьте интернет и попробуйте ещё раз.'
    },
    cloud: {
      status: 'Сервер ответил ошибкой ',
      parse: 'Сервер ответил не так, как ждали. Попробуйте ещё раз через минуту.',
      timeout: 'Сервер долго не отвечает. Попробуйте ещё раз.',
      offline: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.'
    }
  };

  // Запасная копия в памяти страницы: если хранилище браузера закрыто или переполнено, вход, код компании
  // и демо живут до перезагрузки, а не теряются сразу. Пока хранилище работает, копия пустая.
  var memory = {};
  function get(k) {
    if (Object.prototype.hasOwnProperty.call(memory, k)) return memory[k];
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }
  function set(k, v) {
    try {
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
      delete memory[k];
    } catch (e) { memory[k] = v; }
  }
  function fail(message, code) { var e = new Error(message); e.code = code; return e; }

  var config = window.SMENA_CONFIG || {};

  /* ---------- Google-таблица ---------- */
  function isApiUrl(u) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/.test(String(u || '').trim());
  }
  // Адрес из принятой ссылки #c= — на случай, когда хранилище браузера недоступно
  var linkUrl = '';
  // Адрес, зашитый через SMENA_CONFIG, главнее сохранённого: ссылка #c= его не перебьёт
  function apiUrl() { return config.apiUrl || get(LS_URL) || linkUrl || ''; }

  // Короткий ID скрипта (часть между /s/ и /exec): по нему видно, к какой таблице подключено устройство.
  // Все ID начинаются одинаково (AKfycb…), поэтому показываем хвост.
  function shortId(url) {
    var m = String(url || '').match(/\/s\/([\w-]+)\/exec/);
    if (!m) return '';
    return m[1].length > 12 ? '…' + m[1].slice(-8) : m[1];
  }

  /* ---------- Облако: код компании и адрес сервера ---------- */
  // Код компании — 6 символов без похожих друг на друга 0/o, 1/l/i. Регистр, пробелы и дефисы не важны.
  function normBiz(code) {
    return String(code == null ? '' : code).toLowerCase()
      .replace(/[\s\-‐-―−]+/g, '')
      .replace(/[авекмнрстух]/g, function (ch) { return LOOKALIKE[ch]; });
  }
  function isBiz(code) { return /^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/.test(code); }
  function biz() {
    var c = normBiz(get(LS_BIZ));
    return isBiz(c) ? c : '';
  }
  function storeBiz(code) { set(LS_BIZ, code || null); }
  // «k7m2qd» → «K7M-2QD»: так код показываем людям. Неполный код — только буквы и цифры, без разметки.
  function bizLabel(code) {
    var c = normBiz(code === undefined ? biz() : code);
    if (isBiz(c)) return (c.slice(0, 3) + '-' + c.slice(3)).toUpperCase();
    return c.replace(/[^a-z0-9]/g, '').toUpperCase();
  }
  function badBizError() {
    return fail('Код компании — 6 символов, например K7M-2QD. Проверьте, нет ли опечатки.', 'nobiz');
  }

  // Адрес сервера: SMENA_CONFIG.cloudApi → для проверки на localhost — localStorage['smena.devApi'] → боевой Worker.
  // Из адресной строки адрес сервера не берём никогда: чужая ссылка не должна уводить пароли на посторонний сервер.
  function isLocalHost() {
    var h = location.hostname;
    return h === 'localhost' || h === '127.0.0.1';
  }
  // Только строка с адресом http(s), всё прочее не считается
  function httpBase(v) {
    v = typeof v === 'string' ? v.trim() : '';
    return /^https?:\/\/[^\s\/?#]+(\/[^\s?#]*)?$/.test(v) ? v : '';
  }
  function cloudApi() {
    var base = httpBase(config.cloudApi);
    if (!base && isLocalHost()) base = httpBase(get(LS_DEV_API));
    return (base || CLOUD_API).replace(/\/+$/, '').replace(/\/api$/, '');
  }
  function cloudEndpoint() { return cloudApi() + '/api'; }

  /* ---------- Сессия и режим ---------- */
  // Сохранённая сессия как есть, без проверки, к какому режиму она относится
  function stored() {
    try {
      var s = JSON.parse(get(LS_SESSION) || 'null');
      return s && s.token ? s : null;
    } catch (e) { return null; }
  }
  function isCloudWhere(where) { return String(where || '').indexOf('cloud:') === 0; }

  // Google, если устройство подключено к таблице; демо — только пока открыт демо-вход; иначе облако
  function mode() {
    if (apiUrl()) return 'google';
    var s = stored();
    return s && s.where === 'demo' ? 'demo' : 'cloud';
  }
  // Где должна быть сессия при нынешнем режиме: адрес таблицы | 'demo' | 'cloud:<код компании>'
  function hereFor(m) { return m === 'google' ? apiUrl() : m === 'demo' ? 'demo' : 'cloud:' + biz(); }

  function session() {
    var s = stored();
    if (!s) return null;
    var m = mode();
    if (m === 'cloud' && !biz()) return null;
    return s.where === hereFor(m) ? s : null;
  }

  // Последний удачный вход: по токену saveSession(data) сам поймёт, куда вошли (демо, таблица или облако)
  var lastAuth = null;
  function saveSession(data, where) {
    data = data || {};
    if (!where && lastAuth && lastAuth.token === data.token) where = lastAuth.where;
    if (!where && !apiUrl() && isBiz(normBiz(data.biz))) where = 'cloud:' + normBiz(data.biz);
    if (!where) {
      // Новый токен после смены пароля — туда же, где текущий вход
      var cur = session();
      where = cur ? cur.where : hereFor(mode());
    }
    if (isCloudWhere(where) && where.slice(6) !== biz()) storeBiz(where.slice(6));
    set(LS_SESSION, JSON.stringify({ token: data.token, role: data.role, name: data.name, where: where }));
  }
  function logout() { set(LS_SESSION, null); }
  function dropCloudSession() { var s = stored(); if (s && isCloudWhere(s.where)) logout(); }

  // Код компании из хвоста #b=…: как набран в ссылке, без проверки формата
  function bizFromLink(raw) {
    try { return normBiz(decodeURIComponent(raw)); } catch (e) { return ''; }
  }
  function linkBizRaw() {
    var m = (location.hash || '').match(/[#&]b=([^&]*)/);
    return m ? m[1] : null;
  }

  function setBiz(code) {
    var c = normBiz(code);
    if (!isBiz(c)) throw badBizError();
    // Вход в прежнюю компанию к новой не относится
    if (c !== biz()) { dropCloudSession(); storeBiz(c); }
    // Ссылка на другую компанию в адресе вернула бы её после перезагрузки
    var raw = linkBizRaw();
    if (raw !== null && bizFromLink(raw) !== c) stripHash();
    return c;
  }
  function forgetBiz() {
    dropCloudSession();
    storeBiz('');
    if (/[#&]b=/.test(location.hash)) stripHash();
  }

  /* ---------- Ссылки для сотрудников ---------- */
  function siteBase() {
    return location.origin && location.origin !== 'null' ? location.origin + location.pathname : location.href.split('#')[0];
  }
  // Хвост адреса для сотрудников: #c= с таблицей или #b= с кодом компании.
  // Пустой в демо и когда адрес таблицы зашит в SMENA_CONFIG.
  function linkHash() {
    if (apiUrl()) return config.apiUrl ? '' : '#c=' + U.b64urlEncode(apiUrl());
    return mode() === 'cloud' && biz() ? '#b=' + biz() : '';
  }
  function stripHash() {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* file:// */ }
  }
  // Держим #c= или #b= в адресе: закладка, ярлык и повторное открытие вернут таблицу или компанию,
  // даже если хранилище браузера очистится
  function keepLinkInAddress() {
    var h = linkHash();
    if (!h || location.hash === h) return;
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { /* file:// */ }
  }
  function workerLink() {
    var base = siteBase(), m = mode();
    if (m === 'google') return base + '#c=' + U.b64urlEncode(apiUrl());
    return m === 'cloud' && biz() ? base + '#b=' + biz() : base;
  }

  var SWITCH_TAIL = '\n\nТекущий вход будет сброшен. Соглашайтесь, только если эту ссылку прислал ваш администратор.';
  // Новое устройство: ссылкой #c= открывают только свою Google-таблицу компании, облачный кабинет так не открывается
  var FRESH_TAIL = '\n\nОблачный кабинет «Смены» по такой ссылке не открывается. Соглашайтесь, только если ваша компания ведёт учёт ' +
    'в своей Google-таблице и эту ссылку прислал ваш администратор: логин, пароль и коды с этого устройства будут уходить в эту таблицу.';

  // Ссылка #c=<base64url адреса Apps Script>
  function readSheetLink(raw) {
    var url = null;
    try { url = U.b64urlDecode(raw); } catch (e) { url = null; }
    var cur = get(LS_URL);
    var bound = biz(), s = stored(), cloudBound = !!bound || !!(s && isCloudWhere(s.where));
    var fresh = !cur && !cloudBound;
    var accepted = false;
    if (!config.apiUrl && url && isApiUrl(url)) {
      if (url === cur) accepted = true;
      // Любую новую таблицу подключаем только с согласия — и на новом устройстве тоже: иначе чужая ссылка
      // тихо уведёт вход и пароль на посторонний скрипт, который ещё и покажет название настоящей компании.
      else if (window.confirm('Подключить это устройство к ' + (cur ? 'другой ' : '') + 'Google-таблице?\n\n' +
        (fresh ? '' : 'Сейчас: ' + (cur ? 'скрипт ' + shortId(cur) : 'облако «Смены»' + (bound ? ', компания ' + bizLabel(bound) : '')) + '\n') +
        'По ссылке: скрипт ' + shortId(url) + (fresh ? FRESH_TAIL + (s ? '\n\nТекущий вход будет сброшен.' : '') : SWITCH_TAIL))) {
        set(LS_URL, url);
        set(LS_SESSION, null);
        accepted = true;
      }
      if (accepted) linkUrl = url;
    }
    // Принятую ссылку оставляем в адресе (см. keepLinkInAddress), отклонённую — убираем
    if (!accepted) stripHash();
  }

  // Ссылка #b=<код компании>. Сервер у всех один, поэтому чужой код не уводит пароли:
  // без входа компанию просто запоминаем, а открытый вход сбрасываем только с согласия.
  function readBizLink(raw) {
    var code = bizFromLink(raw);
    var accepted = false;
    if (!config.apiUrl && isBiz(code)) {
      var cur = get(LS_URL), s = session();
      if (cur) {
        // Устройство работает с Google-таблицей: в облако переводим только с согласия
        if (window.confirm('Переключить это устройство с Google-таблицы на облако «Смены»?\n\n' +
          'Сейчас: скрипт ' + shortId(cur) + '\nПо ссылке: компания ' + bizLabel(code) + SWITCH_TAIL)) {
          set(LS_URL, null);
          set(LS_SESSION, null);
          storeBiz(code);
          accepted = true;
        }
      } else if (!s || s.where === 'cloud:' + code) {
        if (code !== biz()) storeBiz(code);
        accepted = true;
      } else if (window.confirm('Переключить на другую компанию?\n\n' +
        'Сейчас: ' + (s.where === 'demo' ? 'демо' : 'компания ' + bizLabel(s.where.slice(6))) +
        '\nПо ссылке: компания ' + bizLabel(code) + SWITCH_TAIL)) {
        set(LS_SESSION, null);
        storeBiz(code);
        accepted = true;
      }
    }
    if (!accepted) stripHash();
  }

  function readLink() {
    var hash = location.hash || '';
    var c = hash.match(/[#&]c=([A-Za-z0-9_-]+)/);
    // В одной ссылке и таблица, и компания: главнее таблица, как было до облака
    if (c) return readSheetLink(c[1]);
    var b = linkBizRaw();
    if (b !== null) readBizLink(b);
  }

  /* ---------- Демо ---------- */
  var demoStore = null, demoCore = null;
  function rnd(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return Array.prototype.slice.call(a); }
  function isDemoLogin(login) { return String(login == null ? '' : login).trim().toLowerCase() === DEMO_LOGIN; }

  function ensureDemo() {
    if (demoCore) return;
    var data = null;
    try { data = JSON.parse(get(DEMO_KEY) || 'null'); } catch (e) { data = null; }
    demoStore = SmenaCore.memoryStore(data || {}, function (d) { set(DEMO_KEY, JSON.stringify(d)); });
    demoCore = SmenaCore.createCore(demoStore, { now: function () { return Date.now(); }, randomBytes: rnd, demo: true });
    if (!demoCore.isReady()) seedDemo();
  }

  function seedDemo() {
    var core = demoCore, store = demoStore;
    var T = Date.now(), tz = 360;
    core.setAdminLogin(DEMO_LOGIN);
    core.setAdminPassword(DEMO_PASSWORD);
    core.setSetting('businessName', 'Кофейня «Арча»');
    core.setSetting('templates', JSON.stringify([
      { name: 'Утро', start: '08:00', end: '17:00', breakMin: 60 },
      { name: 'День', start: '12:00', end: '21:00', breakMin: 60 },
      { name: 'Кухня', start: '09:00', end: '21:00', breakMin: 60 },
      { name: 'Вечер', start: '16:00', end: '23:00', breakMin: 30 }
    ]));
    var admin = core.handle({ action: 'adminLogin', login: DEMO_LOGIN, password: DEMO_PASSWORD }).data.token;
    var people = [
      { name: 'Айгерим Садыкова', position: 'Бариста', payType: 'hour', rate: 220, color: '#5B8DEF', days: [0, 1, 2, 3, 4], t: ['08:00', '17:00', 60] },
      { name: 'Нурлан Абдыкалыков', position: 'Бариста', payType: 'hour', rate: 220, color: '#F2994A', days: [2, 3, 4, 5, 6], t: ['12:00', '21:00', 60] },
      { name: 'Бакыт Осмонов', position: 'Повар', payType: 'shift', rate: 1800, color: '#27AE60', days: 'twoByTwo', t: ['09:00', '21:00', 60] },
      { name: 'Жибек Исакова', position: 'Кассир', payType: 'hour', rate: 180, color: '#D96BA0', days: [0, 1, 3, 4, 5], t: ['10:00', '19:00', 60] },
      { name: 'Тимур Ким', position: 'Курьер', payType: 'shift', rate: 1200, color: '#3AAFA9', days: [1, 2, 3, 4, 5], t: ['11:00', '20:00', 30] },
      { name: 'Чынара Асанова', position: 'Управляющая', payType: 'month', rate: 45000, color: '#9B51E0', days: [0, 1, 2, 3, 4], t: ['09:00', '18:00', 60] }
    ];
    var pins = {};
    // В демо все работают давно — иначе оклад считался бы с сегодняшнего дня
    var hired = new Date(T + tz * 60000 - 120 * 86400000).toISOString().slice(0, 10);
    people.forEach(function (p) {
      var r = core.handle({ action: 'saveStaff', token: admin, staff: { name: p.name, position: p.position, payType: p.payType, rate: p.rate, color: p.color, startDate: hired, phone: '+996 700 ' + (100000 + Math.floor(Math.random() * 899999)) } }).data;
      p.id = r.staff.id; pins[p.id] = r.pin;
    });
    store.setPrivate('demoPins', JSON.stringify(pins));
    // Команды демо: управляющая — без команды, чтобы было видно и этот случай
    [['Зал', '#5B8DEF', [0, 1, 3]], ['Кухня', '#27AE60', [2]], ['Доставка', '#3AAFA9', [4]]].forEach(function (t) {
      core.handle({ action: 'saveTeam', token: admin, team: { name: t[0], color: t[1] }, members: t[2].map(function (i) { return people[i].id; }) });
    });

    // Псевдослучайность с зерном — демо одинаково «живое» после сброса
    var seed = 7;
    var rand = function () { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    var today = U.localDate(T, tz);
    var start = U.addDays(U.mondayOf(today), -21), end = U.addDays(U.mondayOf(today), 27);
    var shifts = [], entries = [];
    U.eachDay(start, end).forEach(function (d) {
      var di = U.dayIndex(d), n = U.diffDays(start, d);
      people.forEach(function (p) {
        var works = p.days === 'twoByTwo' ? (n % 4) < 2 : p.days.indexOf(di) >= 0;
        if (!works) return;
        var sh = { id: core.rid(), staffId: p.id, staffName: p.name, date: d, start: p.t[0], end: p.t[1], breakMin: String(p.t[2]), note: '' };
        shifts.push(sh);
        var span = U.shiftSpan(sh, tz);
        if (d > today) return;
        var skip = d < today && rand() < 0.05;
        if (skip) return;
        var lateMin = rand() < 0.18 ? 6 + Math.floor(rand() * 25) : Math.floor(rand() * 9) - 6;
        var inMs = span.start + lateMin * 60000 + Math.floor(rand() * 50) * 1000;
        if (inMs > T) return; // ещё не пришёл
        var outMs = span.end + (Math.floor(rand() * 25) - 5) * 60000;
        var row = {
          id: core.rid(), staffId: p.id, staffName: p.name, date: d, inAt: U.isoLocal(inMs, tz), outAt: outMs < T ? U.isoLocal(outMs, tz) : '',
          source: 'worker', inGeo: '42.8746,74.5698,' + (8 + Math.floor(rand() * 20)), outGeo: '', note: '', edited: ''
        };
        if (row.outAt) row.outGeo = '42.8747,74.5699,' + (8 + Math.floor(rand() * 20));
        entries.push(row);
      });
    });
    // Сегодня одна из кассиров опаздывает и ещё не пришла — для живой главной
    var zhibek = people[3];
    entries = entries.filter(function (e) {
      if (e.staffId !== zhibek.id || e.date !== today) return true;
      var plan = shifts.filter(function (s) { return s.staffId === zhibek.id && s.date === today; })[0];
      return !plan || U.shiftSpan(plan, tz).end < T;
    });
    // Курьер забыл закрыть смену позавчера
    var timur = people[4];
    entries.forEach(function (e) {
      if (e.staffId === timur.id && e.date === U.addDays(today, -2)) { e.outAt = ''; e.outGeo = ''; }
    });
    store.insertMany('shifts', shifts);
    store.insertMany('entries', entries);

    var period = U.periodOf(today, 'month');
    var adj = [];
    var addAdj = function (p, date, type, amount, note) {
      if (date > today) return;
      adj.push({ id: core.rid(), staffId: p.id, staffName: p.name, date: date, type: type, amount: String(amount), note: note, createdAt: U.isoLocal(T, tz) });
    };
    var tenth = period.from.slice(0, 8) + '10';
    people.forEach(function (p, i) { if (i !== 5) addAdj(p, tenth, 'advance', p.payType === 'hour' ? 5000 : 6000, 'Аванс'); });
    addAdj(people[0], U.addDays(today, -1) < period.from ? today : U.addDays(today, -1), 'bonus', 1500, 'Лучшая выручка недели');
    addAdj(people[1], period.from.slice(0, 8) + '05', 'fine', 300, 'Опоздание без предупреждения');
    // Прошлый месяц закрыт выплатами
    var prev = U.periodOf(U.addDays(period.from, -1), 'month');
    people.forEach(function (p) { addAdj(p, prev.to, 'payout', p.payType === 'month' ? 45000 : (p.payType === 'hour' ? 33000 : 26000), 'Зарплата за прошлый месяц'); });
    store.insertMany('adjustments', adj);
  }

  function demoHints() {
    ensureDemo();
    var pins = {};
    try { pins = JSON.parse(demoStore.getPrivate('demoPins') || '{}'); } catch (e) { pins = {}; }
    return {
      login: DEMO_LOGIN,
      password: DEMO_PASSWORD,
      staff: demoStore.all('staff').filter(function (s) { return s.active === '1' && pins[s.id]; }).map(function (s) {
        return { name: s.name, position: s.position, color: s.color, pin: pins[s.id] };
      })
    };
  }
  function rememberDemoPin(action, res) {
    if (!res || !res.ok || !res.data || !res.data.pin || (action !== 'saveStaff' && action !== 'resetPin')) return;
    var pins = {};
    try { pins = JSON.parse(demoStore.getPrivate('demoPins') || '{}'); } catch (e) { pins = {}; }
    pins[res.data.staff.id] = res.data.pin;
    demoStore.setPrivate('demoPins', JSON.stringify(pins));
  }
  // Демо-данные начинаются заново; вход в облако или таблицу сброс демо не трогает
  function resetDemo() {
    set(DEMO_KEY, null); demoStore = null; demoCore = null;
    var s = stored();
    if (s && s.where === 'demo') logout();
  }

  /* ---------- Запросы ---------- */
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // kind: 'google' | 'cloud' — от него зависят тексты ошибок
  function remote(url, req, kind) {
    var t = TEXTS[kind] || TEXTS.google;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, kind === 'cloud' ? 20000 : 30000);
    var init = { method: 'POST', body: JSON.stringify(req), redirect: 'follow', signal: ctrl ? ctrl.signal : undefined };
    if (kind === 'cloud') {
      // Сервер «Смены» никуда не перенаправляет: редирект не должен унести тело с паролем на другой адрес.
      // Cookie серверу не нужны.
      init.redirect = 'error';
      init.credentials = 'omit';
    }
    return fetch(url, init)
      .then(function (r) {
        if (!r.ok) {
          if (kind === 'cloud' && r.status === 413) throw fail('Слишком много данных в одном запросе. Сократите текст и попробуйте ещё раз.', 'bad');
          throw fail(t.status + r.status, 'network');
        }
        return r.text();
      })
      .then(function (text) {
        try { return JSON.parse(text); } catch (e) { throw fail(t.parse, 'network'); }
      })
      .catch(function (e) {
        if (e.code) throw e;
        throw fail(e.name === 'AbortError' ? t.timeout : t.offline, 'network');
      })
      .finally(function () { clearTimeout(timer); });
  }

  var authLostHandler = null;
  // Исчерпан бесплатный лимит Cloudflare (код 'quota'): текст сервера показываем как есть, сами не повторяем
  var QUOTA_TEXT = 'Сервис временно перегружен. Попробуйте позже — лимит обновляется в 06:00 по Бишкеку.';
  // «через 1385 мин.» → «через ~23 ч.»: суточную паузу в минутах не посчитать в уме.
  // Точку в конце фразы сохраняем: к тексту может добавиться следующее предложение
  function friendlyWait(message) {
    return String(message || '').replace(/через\s+(\d+)\s*мин\.?/, function (all, n) {
      n = +n;
      return n > 90 ? 'через ~' + Math.max(2, Math.round(n / 60)) + ' ч' + (/\.$/.test(all) ? '.' : '') : all;
    });
  }
  // withToken: запрос шёл с токеном сессии. Только тогда 'auth' значит «сессия потеряна»;
  // неверный или архивный код на странице входа страницу не перезагружает.
  // ownBiz: облачный запрос шёл в компанию текущей сессии — 'nobiz' значит, что кабинет удалён.
  function unwrap(res, withToken, ownBiz) {
    if (res && res.ok) return res.data;
    // Ответ без кода (или вообще не того вида) — 'server', чтобы экрану всегда было по чему решать
    var code = (res && res.code) || 'server';
    var e = fail((res && res.error) || (code === 'quota' ? QUOTA_TEXT : 'Что-то пошло не так'), code);
    if (code === 'throttle' || code === 'limit') e.message = friendlyWait(e.message);
    var lost = withToken && (e.code === 'auth' || (e.code === 'nobiz' && ownBiz));
    if (lost && e.code === 'nobiz') {
      // Код компании никто не вводил: кабинет удалили (например, с другого устройства) — так и говорим
      var s = stored();
      e.message = 'Кабинет компании удалён или больше недоступен.' + (s && s.role === 'admin' ? '' : ' Обратитесь к администратору.');
      forgetBiz();
    }
    if (lost && authLostHandler) authLostHandler(e);
    throw e;
  }
  function noBizError() {
    return fail('Укажите код компании — его даёт администратор (6 символов, например K7M-2QD).', 'nobiz');
  }

  // Куда идёт запрос: таблица, если подключена; демо — для входа demo/demo123 или пока открыт демо-вход; иначе облако
  function routeFor(action, req) {
    if (apiUrl()) return 'google';
    if (AUTH_ACTIONS[action]) return action === 'adminLogin' && isDemoLogin(req.login) ? 'demo' : 'cloud';
    return mode();
  }

  // Запоминаем, куда вошли, и убираем следы удалённого кабинета
  function after(route, req, data) {
    if (AUTH_ACTIONS[req.action] && data && data.token) {
      var where = route === 'demo' ? 'demo' : route === 'google' ? apiUrl() : '';
      if (route === 'cloud') {
        // Без верного кода компании вход сохранился бы полусломанным: сессия есть, а компании нет
        var code = normBiz(data.biz || req.biz);
        if (!isBiz(code)) throw fail(TEXTS.cloud.parse, 'server');
        where = 'cloud:' + code;
      }
      lastAuth = { token: data.token, where: where };
    }
    if (req.action === 'deleteBusiness' && route === 'cloud' && req.biz === biz()) forgetBiz();
    return data;
  }

  function send(route, req) {
    var withToken = !!req.token;
    if (route === 'demo') {
      ensureDemo();
      return delay(90 + Math.random() * 160).then(function () {
        var res = demoCore.handle(JSON.parse(JSON.stringify(req)));
        rememberDemoPin(req.action, res);
        return after(route, req, unwrap(JSON.parse(JSON.stringify(res)), withToken, false));
      });
    }
    if (route === 'google') {
      return remote(apiUrl(), req, 'google').then(function (res) { return after(route, req, unwrap(res, withToken, false)); });
    }
    // Облако: код компании подставляем сами — из сессии или устройства. Явный код проверяем до сети.
    if (req.biz !== undefined && req.biz !== null && req.biz !== '') {
      req.biz = normBiz(req.biz);
      if (!isBiz(req.biz)) return Promise.reject(badBizError());
    } else {
      delete req.biz;
      if (!NO_BIZ_ACTIONS[req.action] && biz()) req.biz = biz();
    }
    if (!req.biz && !NO_BIZ_ACTIONS[req.action]) return Promise.reject(noBizError());
    var s = session();
    // Токен своей компании в чужую не отправляем
    if (s && req.token === s.token && req.biz !== biz()) delete req.token;
    withToken = !!req.token;
    var ownBiz = !!s && s.token === req.token && req.biz === biz();
    return remote(cloudEndpoint(), req, 'cloud').then(function (res) { return after(route, req, unwrap(res, withToken, ownBiz)); });
  }

  function call(action, payload) {
    var req = Object.assign({ action: action }, payload || {});
    var route = routeFor(action, req);
    var s = AUTH_ACTIONS[action] ? null : session();
    if (s && !req.token) req.token = s.token;
    return send(route, req);
  }

  /* ---------- Входы ---------- */
  function googleBlocked() {
    return fail('Это устройство работает с Google-таблицей. Чтобы создать кабинет в облаке «Смены», сначала отключите таблицу.', 'google');
  }
  function saved(data) { saveSession(data); return data; }

  // Администратор: demo — демо в браузере (если нет таблицы); подключена таблица — в неё; иначе облако
  function loginAdmin(login, password) {
    var req = { action: 'adminLogin', login: login, password: password };
    return send(routeFor('adminLogin', req), req).then(saved);
  }
  // Сотрудник: opts.demo — демо-сотрудник; подключена таблица — в неё; иначе облако с кодом компании устройства
  function loginWorker(pin, opts) {
    var req = { action: 'login', pin: String(pin == null ? '' : pin) };
    var route = apiUrl() ? 'google' : 'cloud';
    if (opts && opts.demo) {
      // Пока подключена таблица, режим всегда Google — демо-вход здесь сразу бы потерялся
      if (apiUrl()) return Promise.reject(fail('На этом устройстве подключена Google-таблица, демо здесь не открыть.', 'google'));
      route = 'demo';
    }
    return send(route, req).then(saved);
  }
  function register(opts) {
    if (apiUrl()) return Promise.reject(googleBlocked());
    opts = opts || {};
    var req = { action: 'register', businessName: opts.businessName, login: opts.login, password: opts.password };
    // Нечисловой часовой пояс не отправляем: сервер подставит Бишкек (+6)
    var tz = opts.tzOffset === undefined || opts.tzOffset === null || opts.tzOffset === '' ? NaN : Number(opts.tzOffset);
    if (isFinite(tz)) req.tzOffset = tz;
    return send('cloud', req).then(saved);
  }
  // Код восстановления: регистр, пробелы и дефисы не важны, кириллица-двойник («НКМР») читается как латиница
  function recoveryUpper(raw) {
    return String(raw == null ? '' : raw).toUpperCase().replace(/[АВЕЁКМНОРСТУХ]/g, function (ch) { return RECOVERY_LOOKALIKE[ch]; });
  }
  function normRecovery(raw) { return recoveryUpper(raw).replace(/[^A-Z0-9]/g, ''); }
  // В коде остались знаки, которые не латиница, не цифры и не разделители (пробел, дефис, тире)
  function recoveryHasJunk(raw) { return /[^A-Z0-9\s\-‐-―−]/.test(recoveryUpper(raw)); }
  function recover(opts) {
    if (apiUrl()) return Promise.reject(fail('Это устройство работает с Google-таблицей: пароль восстанавливает функция resetPassword в Apps Script.', 'google'));
    opts = opts || {};
    return send('cloud', { action: 'recover', login: opts.login, recoveryCode: normRecovery(opts.recoveryCode), newPassword: opts.newPassword }).then(saved);
  }

  /* ---------- Подключение Google-таблицы ---------- */
  // Проверить адрес Apps Script и запомнить его
  function connect(url) {
    url = String(url || '').trim();
    if (!isApiUrl(url)) return Promise.reject(new Error('Ссылка должна выглядеть так: https://script.google.com/macros/s/…/exec'));
    return remote(url, { action: 'info' }, 'google').then(function (res) { return unwrap(res, false, false); }).then(function (info) {
      if (!info.ready) throw new Error('Таблица подключена, но пароль не задан: запустите в Apps Script функцию setup.');
      set(LS_URL, url); logout();
      linkUrl = '';
      stripHash();
      return info;
    });
  }
  // Убираем и #c= из адреса, иначе после перезагрузки ссылка подключит таблицу снова. Устройство вернётся в облако.
  function disconnect() { set(LS_URL, null); linkUrl = ''; logout(); stripHash(); }

  readLink();

  return {
    call: call,
    mode: mode,
    apiUrl: apiUrl,
    scriptId: function () { return shortId(apiUrl()); },
    linkHash: linkHash,
    keepLinkInAddress: keepLinkInAddress,
    isApiUrl: isApiUrl,
    session: session,
    saveSession: function (data) { saveSession(data); },
    logout: logout,
    connect: connect,
    disconnect: disconnect,
    workerLink: workerLink,
    demoHints: demoHints,
    resetDemo: resetDemo,
    onAuthLost: function (fn) { authLostHandler = fn; },
    loginAdmin: loginAdmin,
    loginWorker: loginWorker,
    register: register,
    recover: recover,
    normRecovery: normRecovery,
    recoveryHasJunk: recoveryHasJunk,
    readLink: readLink,
    biz: biz,
    setBiz: setBiz,
    forgetBiz: forgetBiz,
    bizLabel: bizLabel,
    cloudApi: cloudApi
  };
})();
