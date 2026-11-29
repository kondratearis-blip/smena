// «Смена» 1.0.0 — код для Google Apps Script. Вставьте целиком в редактор (Расширения → Apps Script).
// Собрано из js/core.js и apps-script/sheets-adapter.js. Не правьте этот файл руками.

/*
 * «Смена» — ядро: входы, отметки, график, табель, начисления, ведомость.
 * Один и тот же файл работает в браузере (демо-режим) и в Google Apps Script (сервер).
 * Поэтому здесь нет DOM, fetch, async и ES-модулей — только чистый JS (ES2015).
 */
var SmenaCore = (function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ---------------- Байты, SHA-256, HMAC, base64url ---------------- */

  function utf8Bytes(str) {
    var out = [];
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var len = bytes.length;
    var msg = bytes.slice();
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var hi = Math.floor(len / 0x20000000), lo = (len << 3) >>> 0;
    msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
      (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var W = new Array(64);
    for (var off = 0; off < msg.length; off += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        W[t] = (msg[off + 4 * t] << 24) | (msg[off + 4 * t + 1] << 16) | (msg[off + 4 * t + 2] << 8) | msg[off + 4 * t + 3];
      }
      for (t = 16; t < 64; t++) {
        var x = W[t - 15], y = W[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[t] + W[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var out = [];
    for (var i = 0; i < 8; i++) out.push((H[i] >>> 24) & 255, (H[i] >>> 16) & 255, (H[i] >>> 8) & 255, H[i] & 255);
    return out;
  }

  function hmac(keyBytes, msgBytes) {
    if (keyBytes.length > 64) keyBytes = sha256(keyBytes);
    var k = keyBytes.slice();
    while (k.length < 64) k.push(0);
    var ipad = [], opad = [];
    for (var i = 0; i < 64; i++) { ipad.push(k[i] ^ 0x36); opad.push(k[i] ^ 0x5c); }
    return sha256(opad.concat(sha256(ipad.concat(msgBytes))));
  }

  function hex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
      if (i + 1 < bytes.length) s += B64[(n >> 6) & 63];
      if (i + 2 < bytes.length) s += B64[n & 63];
    }
    return s;
  }
  function b64urlDecode(str) {
    var out = [], buf = 0, bits = 0;
    for (var i = 0; i < str.length; i++) {
      var v = B64.indexOf(str[i]);
      if (v < 0) return null;
      buf = (buf << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); }
    }
    return out;
  }
  function bytesToUtf8(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += '%' + (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    try { return decodeURIComponent(s); } catch (e) { return null; }
  }

  function safeEqual(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }

  /* ---------------- Даты и время (местное время компании) ---------------- */

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !isNaN(Date.parse(s + 'T00:00:00Z')); }
  function isTime(s) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s)); }
  function isMonth(s) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s)); }

  // Местные части даты: сдвигаем на смещение пояса и читаем UTC-поля
  function shifted(ms, tz) { return new Date(ms + tz * 60000); }
  function localDate(ms, tz) {
    var d = shifted(ms, tz);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function localTime(ms, tz) {
    var d = shifted(ms, tz);
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }
  function localMinutes(ms, tz) { var d = shifted(ms, tz); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
  function toUtcMs(date, time, tz) {
    var p = date.split('-'), t = (time || '00:00').split(':');
    return Date.UTC(+p[0], +p[1] - 1, +p[2], +t[0], +t[1]) - tz * 60000;
  }
  function isoLocal(ms, tz) {
    var d = shifted(ms, tz);
    var sign = tz >= 0 ? '+' : '-', a = Math.abs(tz);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) +
      sign + pad(Math.floor(a / 60)) + ':' + pad(a % 60);
  }
  function parseMs(iso) { if (!iso) return NaN; return Date.parse(iso); }
  // Время отметки только в нашем формате (2026-11-13T09:20:00+06:00). Руками вписанное «09:15»
  // или «05.11.2026 09:00» даёт NaN, а не мусорные часы.
  var STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
  function stampMs(iso) { return STAMP_RE.test(String(iso || '')) ? Date.parse(iso) : NaN; }
  function addDays(date, n) {
    var p = date.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function dayIndex(date) { // 0 = понедельник … 6 = воскресенье
    var p = date.split('-');
    return (new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay() + 6) % 7;
  }
  function mondayOf(date) { return addDays(date, -dayIndex(date)); }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function monthBounds(month) {
    var p = month.split('-');
    return { from: month + '-01', to: month + '-' + pad(daysInMonth(+p[0], +p[1])) };
  }
  function eachDay(from, to) {
    var out = [], d = from, guard = 0;
    while (d <= to && guard++ < 800) { out.push(d); d = addDays(d, 1); }
    return out;
  }
  function diffDays(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
  // «18 ноября» — день в текстах ошибок (месяц в родительном падеже). Без Ui: работает и в Apps Script.
  var MONTHS_GENITIVE = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function dayLabel(date) {
    if (!isDate(date)) return str(date);
    return (+date.slice(8, 10)) + ' ' + (MONTHS_GENITIVE[+date.slice(5, 7) - 1] || '');
  }

  // Период выплат, в который попадает дата
  function periodOf(date, payPeriod) {
    var month = date.slice(0, 7), b = monthBounds(month);
    if (payPeriod === 'half') {
      var day = +date.slice(8, 10);
      return day <= 15 ? { from: b.from, to: month + '-15' } : { from: month + '-16', to: b.to };
    }
    return b;
  }

  // Начало и конец смены графика в мс (ночная смена — до следующего дня)
  function shiftSpan(sh, tz) {
    var s = toUtcMs(sh.date, sh.start, tz), e = toUtcMs(sh.date, sh.end, tz);
    if (e <= s) e += 86400000;
    return { start: s, end: e };
  }
  function shiftHours(sh, tz) {
    var sp = shiftSpan(sh, tz);
    return Math.max(0, (sp.end - sp.start) / 3600000 - (num(sh.breakMin) / 60));
  }

  /* ---------------- Мелочи ---------------- */

  function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.').replace(/\s/g, '')); return isFinite(n) ? n : 0; }
  function round1(n) { return Math.round(n * 10) / 10; }
  function str(v, max) { v = v === undefined || v === null ? '' : String(v).trim(); return max ? v.slice(0, max) : v; }

  function AppError(message, code) { this.message = message; this.code = code || 'bad'; this.isApp = true; }
  function fail(message, code) { throw new AppError(message, code); }

  /* ---------------- Схема таблиц (листы Google-таблицы) ---------------- */

  var SCHEMA = {
    staff: {
      title: 'Сотрудники',
      cols: ['id', 'name', 'position', 'phone', 'payType', 'rate', 'color', 'active', 'pinHash', 'pinVersion', 'note', 'createdAt', 'startDate', 'archivedAt', 'teamId'],
      heads: ['ID', 'Имя', 'Должность', 'Телефон', 'Оплата (hour — в час, shift — за смену, month — оклад)', 'Ставка', 'Цвет', 'Работает (1 — да, 0 — архив)', 'Код входа (зашифрован)', 'Версия кода', 'Заметка', 'Добавлен', 'Работает с', 'В архиве с', 'Команда (ID из настроек)']
    },
    shifts: {
      title: 'График',
      cols: ['id', 'staffId', 'staffName', 'date', 'start', 'end', 'breakMin', 'note'],
      heads: ['ID', 'ID сотрудника', 'Сотрудник', 'Дата', 'Начало', 'Конец', 'Перерыв, мин', 'Заметка']
    },
    entries: {
      title: 'Табель',
      cols: ['id', 'staffId', 'staffName', 'date', 'inAt', 'outAt', 'source', 'inGeo', 'outGeo', 'note', 'edited'],
      heads: ['ID', 'ID сотрудника', 'Сотрудник', 'Дата', 'Пришёл', 'Ушёл', 'Кто отметил', 'Где отметил приход', 'Где отметил уход', 'Заметка', 'Исправлено админом']
    },
    adjustments: {
      title: 'Начисления',
      cols: ['id', 'staffId', 'staffName', 'date', 'type', 'amount', 'note', 'createdAt'],
      heads: ['ID', 'ID сотрудника', 'Сотрудник', 'Дата (период)', 'Тип (bonus, fine, advance, payout)', 'Сумма', 'Заметка', 'Записано']
    },
    settings: {
      title: 'Настройки',
      cols: ['id', 'value'],
      heads: ['Ключ', 'Значение']
    }
  };

  var DEFAULT_TEMPLATES = [
    { name: 'Утро', start: '09:00', end: '18:00', breakMin: 60 },
    { name: 'День', start: '12:00', end: '21:00', breakMin: 60 },
    { name: 'Вечер', start: '16:00', end: '00:00', breakMin: 30 },
    { name: 'Сутки', start: '09:00', end: '09:00', breakMin: 120 }
  ];

  var DEFAULTS = {
    businessName: 'Моя компания',
    currency: 'сом',
    tzOffset: '360',
    lateGrace: '5',
    roundMinutes: '0',
    hoursSource: 'actual',
    deductBreak: '1',
    payPeriod: 'month',
    staleHours: '16', // длинные смены по графику («Сутки») продлевает правило «конец смены + 2 ч»
    workerSeesMoney: '1',
    geoLat: '',
    geoLng: '',
    geoRadius: '0',
    templates: JSON.stringify(DEFAULT_TEMPLATES),
    teams: '[]' // команды: [{ id, name, color }], у сотрудника — teamId
  };
  var SETTING_KEYS = Object.keys(DEFAULTS);
  var PAY_TYPES = { hour: 1, shift: 1, month: 1 };
  var ADJ_TYPES = { bonus: 1, fine: 1, advance: 1, payout: 1 };
  var COLORS = ['#5B8DEF', '#F2994A', '#27AE60', '#EB5757', '#9B51E0', '#2D9CDB', '#E2B93B', '#E07A5F', '#3AAFA9', '#BB6BD9', '#6C7A89', '#D96BA0'];

  function parseTemplates(raw) {
    try {
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return DEFAULT_TEMPLATES.slice();
      return arr.filter(function (t) { return t && isTime(t.start) && isTime(t.end); }).slice(0, 12).map(function (t) {
        return { name: str(t.name, 24) || (t.start + '–' + t.end), start: t.start, end: t.end, breakMin: Math.max(0, Math.min(600, Math.round(num(t.breakMin)))) };
      });
    } catch (e) { return DEFAULT_TEMPLATES.slice(); }
  }

  // Команды сотрудников: список в настройках, испорченные записи и повторы id отбрасываем
  var MAX_TEAMS = 30;
  function isColor(c) { return /^#[0-9a-fA-F]{6}$/.test(c || ''); }
  function parseTeams(raw) {
    var arr;
    try { arr = JSON.parse(raw || '[]'); } catch (e) { return []; }
    if (!Array.isArray(arr)) return [];
    var seen = {};
    return arr.filter(function (t) {
      if (!t || !/^[a-z0-9]{4,16}$/.test(String(t.id)) || seen[t.id] || !str(t.name, 40)) return false;
      seen[t.id] = 1;
      return true;
    }).slice(0, MAX_TEAMS).map(function (t) {
      return { id: String(t.id), name: str(t.name, 40), color: isColor(t.color) ? t.color : COLORS[0] };
    });
  }

  /* ---------------- Расчёт дней и ведомости (чистые функции) ---------------- */

  // Итоги ведомости по строкам (вся ведомость или только выбранная команда)
  function payrollTotals(rows) {
    var totals = { base: 0, bonus: 0, fine: 0, advance: 0, payout: 0, total: 0, paid: 0, due: 0, hours: 0, shifts: 0 };
    rows.forEach(function (r) { Object.keys(totals).forEach(function (k) { totals[k] += r[k]; }); });
    totals.hours = Math.round(totals.hours * 100) / 100;
    return totals;
  }

  // Незакрытая отметка «зависла» (её закрывает админ, а сотрудник может начать новую), когда прошло
  // больше staleHours от прихода И больше 2 часов после конца смены по графику на дату отметки.
  // shifts — смены этого сотрудника (лишние даты отсеиваются), st — настройки, nowMs — сейчас.
  function entryStale(entry, shifts, st, nowMs) {
    if (!entry || entry.outAt) return false;
    var inMs = stampMs(entry.inAt);
    if (!isFinite(inMs)) return true; // испорченное время прихода — сменой «идёт» не считаем
    var tz = num(st.tzOffset);
    var limit = inMs + Math.max(1, num(st.staleHours)) * 3600000;
    (shifts || []).forEach(function (sh) {
      if (sh.date !== entry.date || !isTime(sh.start) || !isTime(sh.end)) return;
      if (sh.staffId && entry.staffId && sh.staffId !== entry.staffId) return;
      var end = shiftSpan(sh, tz).end + 2 * 3600000;
      if (end > limit) limit = end;
    });
    return nowMs > limit;
  }

  // Сводка по дням для одного сотрудника.
  // st — настройки (как из settings()), nowMs — текущее время.
  function staffDays(staff, from, to, shifts, entries, st, nowMs) {
    var tz = num(st.tzOffset), grace = num(st.lateGrace), roundMin = num(st.roundMinutes);
    var today = localDate(nowMs, tz);
    var source = st.hoursSource || 'actual';
    var byDate = {}, closedBy = {};
    var mine = shifts.filter(function (sh) { return sh.staffId === staff.id; });
    eachDay(from, to).forEach(function (d) {
      byDate[d] = { date: d, plan: [], entries: [], planHours: 0, planBreakH: 0, actualHours: 0, hours: 0, worked: false, byPlan: false, lateMin: 0, open: false, stale: false, bad: false };
    });
    mine.forEach(function (sh) {
      if (!byDate[sh.date]) return;
      var day = byDate[sh.date];
      day.plan.push(sh);
      day.planHours += shiftHours(sh, tz);
      day.planBreakH += num(sh.breakMin) / 60;
    });
    entries.forEach(function (en) {
      if (en.staffId !== staff.id || !byDate[en.date]) return;
      var day = byDate[en.date];
      day.entries.push(en);
      var inMs = stampMs(en.inAt), outMs = en.outAt ? stampMs(en.outAt) : NaN;
      // Время испорчено ручной правкой — часов не даём, день помечаем, чтобы его исправили в табеле
      if (!isFinite(inMs) || (en.outAt && !isFinite(outMs))) { day.bad = true; day.stale = true; return; }
      if (!en.outAt) {
        day.open = true;
        if (entryStale(en, mine, st, nowMs)) day.stale = true;
        return;
      }
      var mins = Math.max(0, (outMs - inMs) / 60000);
      if (roundMin > 0) mins = Math.round(mins / roundMin) * roundMin;
      day.actualHours += mins / 60;
      (closedBy[en.date] = closedBy[en.date] || []).push({ inMs: inMs, outMs: outMs });
    });
    var list = [];
    Object.keys(byDate).sort().forEach(function (d) {
      var day = byDate[d];
      day.plan.sort(function (a, b) { return a.start < b.start ? -1 : 1; });
      day.entries.sort(function (a, b) { return a.inAt < b.inAt ? -1 : 1; });
      // Перерыв по графику вычитаем из факта, если смена длиннее 4 часов.
      // Перерыв, на который сотрудник уходил с отметкой (ушёл и снова пришёл внутри одной смены),
      // уже не оплачен — его второй раз не вычитаем. Промежуток между двумя сменами дня — не перерыв.
      if (st.deductBreak === '1' && day.planBreakH > 0 && day.actualHours > 4) {
        var closed = (closedBy[d] || []).sort(function (a, b) { return a.inMs - b.inMs; });
        var deduct = 0;
        day.plan.forEach(function (sh) {
          var br = num(sh.breakMin) / 60;
          if (!(br > 0)) return;
          var sp = shiftSpan(sh, tz), gap = 0;
          for (var i = 1; i < closed.length; i++) {
            var gs = closed[i - 1].outMs, ge = closed[i].inMs;
            if (ge > gs && gs >= sp.start && ge <= sp.end) gap += (ge - gs) / 3600000;
          }
          deduct += Math.max(0, br - gap);
        });
        day.actualHours = Math.max(0, day.actualHours - deduct);
      }
      // Опоздание: первый приход против начала первой смены
      var firstIn = NaN;
      for (var k = 0; k < day.entries.length && !isFinite(firstIn); k++) firstIn = stampMs(day.entries[k].inAt);
      if (day.plan.length && isFinite(firstIn)) {
        var planStart = shiftSpan(day.plan[0], tz).start;
        var late = Math.round((firstIn - planStart) / 60000);
        if (late > grace) day.lateMin = late;
      }
      if (source === 'plan') {
        day.hours = d <= today ? day.planHours : 0;
        day.worked = d <= today && day.plan.length > 0;
        day.byPlan = day.worked;
      } else if (source === 'mixed' && day.actualHours === 0 && !day.open && day.plan.length && d < today) {
        day.hours = day.planHours;
        day.worked = true;
        day.byPlan = true;
      } else {
        day.hours = day.actualHours;
        day.worked = day.actualHours > 0;
      }
      day.hours = Math.round(day.hours * 100) / 100;
      day.planHours = Math.round(day.planHours * 100) / 100;
      day.actualHours = Math.round(day.actualHours * 100) / 100;
      list.push(day);
    });
    return list;
  }

  function payrollRow(staff, from, to, shifts, entries, adjustments, st, nowMs) {
    var tz = num(st.tzOffset), today = localDate(nowMs, tz);
    var days = staffDays(staff, from, to, shifts, entries, st, nowMs);
    var r = {
      staffId: staff.id, name: staff.name, position: staff.position, color: staff.color, payType: staff.payType,
      rate: num(staff.rate), active: staff.active, shifts: 0, plannedShifts: 0, hours: 0, planHours: 0,
      lateCount: 0, lateMin: 0, openCount: 0, base: 0, bonus: 0, fine: 0, advance: 0, payout: 0,
      total: 0, paid: 0, due: 0, days: days, adjustments: []
    };
    days.forEach(function (d) {
      if (d.worked) r.shifts++;
      if (d.plan.length) r.plannedShifts++;
      r.hours += d.hours;
      r.planHours += d.planHours;
      if (d.lateMin > 0) { r.lateCount++; r.lateMin += d.lateMin; }
      if (d.stale) r.openCount++;
    });
    if (staff.payType === 'hour') r.base = r.rate * r.hours;
    else if (staff.payType === 'shift') r.base = r.rate * r.shifts;
    else {
      // Оклад: стоимость дней периода, когда человек работал в компании
      // [max(from, startDate), min(to, archivedAt)], × доля отработанных смен от графика в эти дни
      var lo = isDate(staff.startDate) && staff.startDate > from ? staff.startDate : from;
      var hi = isDate(staff.archivedAt) && staff.archivedAt < to ? staff.archivedAt : to;
      var wShifts = 0, wPlanned = 0;
      days.forEach(function (d) {
        if (d.date < lo || d.date > hi) return;
        if (d.worked) wShifts++;
        if (d.plan.length) wPlanned++;
      });
      // Старая запись архива без даты ухода и без смен в периоде — оклад не начисляем
      var goneLegacy = staff.active !== '1' && !isDate(staff.archivedAt) && r.shifts === 0 && r.plannedShifts === 0;
      var value = 0;
      if (!goneLegacy) days.forEach(function (d) {
        if (d.date < lo || d.date > hi) return;
        var p = d.date.split('-');
        if (wPlanned > 0 || d.date <= today) value += r.rate / daysInMonth(+p[0], +p[1]);
      });
      var share = wPlanned > 0 ? Math.min(1, wShifts / wPlanned) : 1;
      r.base = value * share;
    }
    r.base = Math.round(r.base);
    adjustments.forEach(function (a) {
      if (a.staffId !== staff.id || a.date < from || a.date > to) return;
      var amt = Math.round(num(a.amount));
      if (ADJ_TYPES[a.type]) r[a.type] += amt;
      r.adjustments.push(a);
    });
    r.hours = Math.round(r.hours * 100) / 100;
    r.planHours = Math.round(r.planHours * 100) / 100;
    r.total = r.base + r.bonus - r.fine;
    r.paid = r.advance + r.payout;
    r.due = r.total - r.paid;
    return r;
  }

  function distanceM(lat1, lng1, lat2, lng2) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad, dLng = (lng2 - lng1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /* ---------------- Ядро с хранилищем ---------------- */

  // store: all, insert, insertMany, update, remove, removeMany, getPrivate, setPrivate, lock
  // env: now(), randomBytes(n) → массив байт, demo (bool), exportPayroll(title, rows) — только Google
  function createCore(store, env) {
    env = env || {};
    var now = env.now || function () { return Date.now(); };
    var randomBytes = env.randomBytes;

    function rid(n) {
      var bytes = randomBytes(n || 10), alphabet = '0123456789abcdefghijkmnopqrstuvwxyz', s = '';
      for (var i = 0; i < bytes.length; i++) s += alphabet[bytes[i] % alphabet.length];
      return s;
    }

    function settings() {
      var s = {};
      SETTING_KEYS.forEach(function (k) { s[k] = DEFAULTS[k]; });
      store.all('settings').forEach(function (row) { if (DEFAULTS.hasOwnProperty(row.id)) s[row.id] = String(row.value); });
      return s;
    }
    function publicSettings(s) {
      var out = {};
      SETTING_KEYS.forEach(function (k) { out[k] = s[k]; });
      out.templatesList = parseTemplates(s.templates);
      if (teamsOn()) out.teamsList = parseTeams(s.teams); else out.teamsOff = TEAMS_OFF;
      out.geoOn = num(s.geoRadius) > 0 && s.geoLat !== '' && s.geoLng !== '';
      return out;
    }
    function setSetting(key, value) {
      var exists = store.all('settings').some(function (r) { return r.id === key; });
      var row = { id: key, value: String(value) };
      if (exists) store.update('settings', key, row); else store.insert('settings', row);
    }
    function tzOf(s) { return num((s || settings()).tzOffset); }

    function secret() {
      var s = store.getPrivate('secret');
      if (!s) { s = hex(randomBytes(32)); store.setPrivate('secret', s); }
      return s;
    }
    function pinHash(pin) { return hex(hmac(utf8Bytes(secret()), utf8Bytes('pin:' + pin))).slice(0, 40); }
    function passwordHash(password, salt) {
      var h = utf8Bytes(salt + ':' + password);
      for (var i = 0; i < 400; i++) h = sha256(h.concat(utf8Bytes(salt)));
      return hex(h);
    }
    function bumpAdminVersion() { store.setPrivate('adminVersion', String(num(store.getPrivate('adminVersion')) + 1)); }
    function setAdminPassword(password) {
      password = String(password || '');
      if (password.length < 6) fail('Пароль — минимум 6 символов');
      if (password.length > 128) fail('Пароль — не длиннее 128 символов');
      var salt = rid(12);
      store.setPrivate('adminSalt', salt);
      store.setPrivate('adminHash', passwordHash(password, salt));
      bumpAdminVersion();
    }
    // Логин администратора: без учёта регистра и пробелов по краям
    function normLogin(login) { return String(login === undefined || login === null ? '' : login).trim().toLowerCase(); }
    function adminLoginName() { return store.getPrivate('adminLogin') || 'admin'; }
    function setAdminLogin(login) {
      login = normLogin(login);
      if (!/^[a-zа-яё0-9._@-]{3,32}$/.test(login)) fail('Логин — от 3 до 32 символов: буквы, цифры, точка, дефис, _ или @');
      store.setPrivate('adminLogin', login);
      bumpAdminVersion();
    }
    function checkAdminPassword(password) {
      var hash = store.getPrivate('adminHash'), salt = store.getPrivate('adminSalt');
      return !!hash && safeEqual(passwordHash(String(password || ''), salt), hash);
    }
    function adminToken() {
      return sign({ r: 'a', s: 'admin', v: String(store.getPrivate('adminVersion') || '0'), e: now() + 14 * 86400000 });
    }
    function generatePassword() {
      var alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', bytes = randomBytes(9), s = '';
      for (var i = 0; i < 9; i++) { s += alphabet[bytes[i] % alphabet.length]; if (i === 2 || i === 5) s += '-'; }
      return s;
    }

    /* ----- Токены ----- */
    function sign(payload) {
      var body = b64url(utf8Bytes(JSON.stringify(payload)));
      return body + '.' + b64url(hmac(utf8Bytes(secret()), utf8Bytes(body)));
    }
    function verify(token) {
      if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
      var parts = token.split('.');
      if (parts.length !== 2) return null;
      var expect = b64url(hmac(utf8Bytes(secret()), utf8Bytes(parts[0])));
      if (!safeEqual(expect, parts[1])) return null;
      var bytes = b64urlDecode(parts[0]);
      if (!bytes) return null;
      try {
        var p = JSON.parse(bytesToUtf8(bytes));
        if (!p || typeof p.e !== 'number' || p.e < now()) return null;
        return p;
      } catch (e) { return null; }
    }
    function requireAdmin(req) {
      var p = verify(req.token);
      if (!p || p.r !== 'a') fail('Войдите как администратор', 'auth');
      if (String(p.v) !== String(store.getPrivate('adminVersion') || '0')) fail('Пароль администратора сменили — войдите снова', 'auth');
      return p;
    }
    // Хранилище может не дать колонку teamId (в Google-таблице столбец занят своей колонкой владельца) —
    // тогда команды выключены: интерфейс их прячет, действия с командами отвечают понятной ошибкой
    var TEAMS_OFF = 'Команды выключены: на листе «Сотрудники» после колонки «В архиве с» стоит ваша колонка. Перенесите её правее — и команды заработают.';
    function teamsOn() { return typeof store.hasColumn !== 'function' || store.hasColumn('staff', 'teamId'); }
    // id команды из запроса: пусто — без команды; неизвестная команда (удалили на другом устройстве) — ошибка
    function knownTeam(id) {
      id = str(id);
      if (!id) return '';
      var ok = parseTeams(settings().teams).some(function (t) { return t.id === id; });
      if (!ok) fail('Команда не найдена — обновите страницу');
      return id;
    }
    function findStaff(id) {
      var list = store.all('staff');
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    function requireWorker(req) {
      var p = verify(req.token);
      if (!p || p.r !== 'w') fail('Войдите по своему коду', 'auth');
      var s = findStaff(p.s);
      if (!s || s.active !== '1') fail('Доступ закрыт — спросите администратора', 'auth');
      if (String(s.pinVersion) !== String(p.v)) fail('Код входа поменяли — введите новый', 'auth');
      return s;
    }

    /* ----- Ограничение неверных попыток ----- */
    // w — коды сотрудников (общий счётчик: код — единственный признак, кто входит),
    // a — попытки с верным логином админа, ax — с любым другим логином (чтобы чужие попытки не закрывали вход админу)
    var LIMITS = { w: [[600000, 10], [86400000, 60]], a: [[600000, 10], [86400000, 40]], ax: [[600000, 10], [86400000, 40]] };
    var LOCK_KEYS = ['fails_w', 'fails_a', 'fails_ax'];
    function throttleCheck(kind) {
      var list = [];
      try { list = JSON.parse(store.getPrivate('fails_' + kind) || '[]'); } catch (e) { list = []; }
      var t = now();
      list = list.filter(function (x) { return t - x < 86400000; });
      LIMITS[kind].forEach(function (lim) {
        var recent = list.filter(function (x) { return t - x < lim[0]; });
        if (recent.length >= lim[1]) {
          var wait = Math.ceil((lim[0] - (t - recent[0])) / 60000);
          fail('Слишком много неверных попыток. Попробуйте через ' + wait + ' мин.', 'throttle');
        }
      });
      return list;
    }
    function throttleFail(kind, list) {
      list.push(now());
      store.setPrivate('fails_' + kind, JSON.stringify(list.slice(-80)));
    }

    /* ----- Представления ----- */
    function publicStaff(s) {
      return {
        id: s.id, name: s.name, position: s.position, phone: s.phone, payType: s.payType, rate: num(s.rate),
        color: s.color, active: s.active, note: s.note, createdAt: s.createdAt, pinVersion: s.pinVersion,
        startDate: s.startDate || '', archivedAt: s.archivedAt || '', teamId: s.teamId || ''
      };
    }
    // Что видит сам сотрудник: без телефона и заметки админа, ставка — только если ему показывают деньги
    function workerStaff(s, st) {
      var out = { id: s.id, name: s.name, position: s.position, color: s.color, payType: s.payType, pinVersion: s.pinVersion, startDate: s.startDate || '' };
      if (st.workerSeesMoney === '1') out.rate = num(s.rate);
      return out;
    }
    function inRange(rows, from, to) { return rows.filter(function (r) { return r.date >= from && r.date <= to; }); }

    function uniquePin() {
      var taken = {};
      store.all('staff').forEach(function (s) { taken[s.pinHash] = 1; });
      for (var tries = 0; tries < 50; tries++) {
        var b = randomBytes(4);
        var n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
        var pin = String(100000 + (n % 900000));
        if (/^(\d)\1+$/.test(pin) || '0123456789'.indexOf(pin) >= 0 || '9876543210'.indexOf(pin) >= 0) continue;
        var h = pinHash(pin);
        if (!taken[h]) return { pin: pin, hash: h };
      }
      fail('Не удалось выдать код, попробуйте ещё раз', 'server');
    }

    function openEntryOf(staffId, st) {
      var t = now(), open = null, stale = null;
      var mine = store.all('shifts').filter(function (s) { return s.staffId === staffId; });
      store.all('entries').forEach(function (e) {
        if (e.staffId !== staffId || e.outAt) return;
        if (!isFinite(stampMs(e.inAt))) return; // испорченное время прихода — исправляет админ в табеле
        if (!entryStale(e, mine, st, t)) { if (!open || e.inAt > open.inAt) open = e; }
        else if (!stale || e.inAt > stale.inAt) stale = e;
      });
      return { open: open, stale: stale };
    }

    // Дата отметки прихода — дата смены по графику, к которой человек пришёл: ночную смену
    // с опозданием после полуночи и ранний приход перед сменой с 00:00 относим к её дате.
    // Подходят смены вчера, сегодня и завтра, если сейчас внутри [начало − 3 ч, конец]; из нескольких —
    // с ближайшим началом. Смены нет — местная дата.
    function clockInDate(staffId, t, tz) {
      var today = localDate(t, tz), from = addDays(today, -1), to = addDays(today, 1);
      var best = null, bestDist = 0;
      store.all('shifts').forEach(function (sh) {
        if (sh.staffId !== staffId || sh.date < from || sh.date > to || !isDate(sh.date) || !isTime(sh.start) || !isTime(sh.end)) return;
        var sp = shiftSpan(sh, tz);
        if (t < sp.start - 3 * 3600000 || t > sp.end) return;
        var dist = Math.abs(t - sp.start);
        if (!best || dist < bestDist) { best = sh; bestDist = dist; }
      });
      return best ? best.date : today;
    }

    function checkGeo(st, geo) {
      var radius = num(st.geoRadius);
      if (!(radius > 0) || st.geoLat === '' || st.geoLng === '') return;
      if (!hasGeo(geo)) fail('Разрешите доступ к геолокации — без неё отметка не проходит', 'geo');
      var dist = distanceM(num(st.geoLat), num(st.geoLng), num(geo.lat), num(geo.lng));
      var slack = Math.min(150, Math.max(0, num(geo.acc)));
      if (dist > radius + slack) {
        var far = dist >= 1000 ? (Math.round(dist / 100) / 10).toString().replace('.', ',') + ' км' : Math.round(dist) + ' м';
        fail('Вы далеко от рабочего места (' + far + '). Отметиться можно на месте.', 'geo');
      }
    }
    function hasGeo(geo) {
      return !!geo && typeof geo.lat === 'number' && typeof geo.lng === 'number' && isFinite(geo.lat) && isFinite(geo.lng);
    }
    function geoStr(geo) {
      if (!hasGeo(geo)) return '';
      return (Math.round(num(geo.lat) * 1e6) / 1e6) + ',' + (Math.round(num(geo.lng) * 1e6) / 1e6) + (geo.acc ? ',' + Math.round(num(geo.acc)) : '');
    }

    function workerPayload(staff) {
      var st = settings(), tz = tzOf(st), t = now(), today = localDate(t, tz);
      var oe = openEntryOf(staff.id, st);
      var period = periodOf(today, st.payPeriod);
      var allShifts = store.all('shifts'), allEntries = store.all('entries');
      var upcoming = allShifts.filter(function (s) { return s.staffId === staff.id && s.date >= addDays(today, -1) && s.date <= addDays(today, 13); })
        .sort(function (a, b) { return (a.date + a.start) < (b.date + b.start) ? -1 : 1; });
      var data = {
        staff: workerStaff(staff, st),
        settings: workerSettings(st),
        now: t, today: today,
        open: oe.open, stale: oe.stale,
        upcoming: upcoming,
        period: period
      };
      if (st.workerSeesMoney === '1') {
        var row = payrollRow(staff, period.from, period.to, inRange(allShifts, period.from, period.to), inRange(allEntries, period.from, period.to), store.all('adjustments'), st, t);
        delete row.days;
        data.summary = row;
      }
      return data;
    }
    function workerSettings(st) {
      var p = publicSettings(st);
      return { businessName: p.businessName, currency: p.currency, tzOffset: p.tzOffset, geoOn: p.geoOn, workerSeesMoney: p.workerSeesMoney, staleHours: p.staleHours, lateGrace: p.lateGrace, payPeriod: p.payPeriod };
    }

    function cleanShift(input, st) {
      var staff = findStaff(str(input.staffId));
      if (!staff) fail('Сотрудник не найден');
      if (!isDate(input.date)) fail('Неверная дата');
      if (!isTime(input.start) || !isTime(input.end)) fail('Время — в формате ЧЧ:ММ');
      var br = Math.round(num(input.breakMin));
      if (br < 0 || br > 600) fail('Перерыв — от 0 до 600 минут');
      var sh = { staffId: staff.id, staffName: staff.name, date: input.date, start: input.start, end: input.end, breakMin: String(br), note: str(input.note, 200) };
      var tz = tzOf(st), sp = shiftSpan(sh, tz);
      if ((sp.end - sp.start) / 60000 <= br) fail('Перерыв длиннее смены');
      return sh;
    }

    function dashboard() {
      var st = settings(), tz = tzOf(st), t = now(), today = localDate(t, tz), grace = num(st.lateGrace);
      var staff = store.all('staff');
      var byId = {};
      staff.forEach(function (s) { byId[s.id] = s; });
      var shifts = store.all('shifts'), entries = store.all('entries');
      var shiftsOf = {};
      shifts.forEach(function (s) { (shiftsOf[s.staffId] = shiftsOf[s.staffId] || []).push(s); });
      var yesterday = addDays(today, -1), tomorrow = addDays(today, 1);
      var onShift = [], stale = [], staleIds = {};
      entries.forEach(function (e) {
        if (e.outAt || !byId[e.staffId]) return;
        var age = t - stampMs(e.inAt);
        var isStale = entryStale(e, shiftsOf[e.staffId], st, t);
        if (isStale) staleIds[e.id] = 1;
        (isStale ? stale : onShift).push({ entry: e, staffId: e.staffId, minutes: isFinite(age) ? Math.round(age / 60000) : 0 });
      });
      // Смены, которые идут сегодня (включая ночные со вчера)
      var dayShifts = shifts.filter(function (s) {
        if (!byId[s.staffId] || byId[s.staffId].active !== '1') return false;
        if (s.date === today) return true;
        if (s.date === yesterday) { var sp = shiftSpan(s, tz); return sp.end > t; }
        return false;
      });
      // Сегодняшние отметки + незакрытые вчерашние и завтрашние (ранний приход перед сменой с 00:00)
      var todayEntries = entries.filter(function (e) { return e.date === today || (!e.outAt && (e.date === yesterday || e.date === tomorrow)); });
      // Каждую отметку относим к смене, с окном которой она пересекается [начало − 2 ч, конец];
      // если таких несколько (две смены в день, ночная со вчера) — к смене с ближайшим началом
      var near = {}, spans = {}, mineOf = {};
      shifts.forEach(function (s) {
        if (s.date < addDays(today, -2) || s.date > tomorrow || !isTime(s.start) || !isTime(s.end)) return;
        (near[s.staffId] = near[s.staffId] || []).push(s);
        spans[s.id] = shiftSpan(s, tz);
      });
      entries.forEach(function (e) {
        var cands = near[e.staffId];
        if (!cands || staleIds[e.id] || e.date < addDays(today, -2) || e.date > tomorrow) return;
        var inMs = stampMs(e.inAt);
        if (!isFinite(inMs)) return;
        var endMs = e.outAt ? stampMs(e.outAt) : t;
        if (!isFinite(endMs)) endMs = inMs;
        var best = null, bestDist = 0;
        cands.forEach(function (s) {
          var sp = spans[s.id];
          if (!(inMs < sp.end && endMs > sp.start - 2 * 3600000)) return;
          var dist = Math.abs(inMs - sp.start);
          if (!best || dist < bestDist) { best = s; bestDist = dist; }
        });
        if (best) (mineOf[best.id] = mineOf[best.id] || []).push(e);
      });
      var plan = dayShifts.map(function (s) {
        var sp = shiftSpan(s, tz);
        var mine = mineOf[s.id] || [];
        var status, lateMin = 0;
        if (mine.length) {
          var first = mine.reduce(function (a, b) { return stampMs(a.inAt) < stampMs(b.inAt) ? a : b; });
          lateMin = Math.max(0, Math.round((stampMs(first.inAt) - sp.start) / 60000));
          if (lateMin <= grace) lateMin = 0;
          status = mine.some(function (e) { return !e.outAt; }) ? 'working' : 'done';
        } else if (t < sp.start) status = 'soon';
        else if (t <= sp.start + grace * 60000) status = 'soon';
        else if (t < sp.end) status = 'late';
        else status = 'absent';
        return { shift: s, staffId: s.staffId, status: status, lateMin: lateMin, startMs: sp.start, endMs: sp.end };
      }).sort(function (a, b) { return a.startMs - b.startMs; });
      var planned = {};
      dayShifts.forEach(function (s) { planned[s.staffId] = 1; });
      var unplanned = todayEntries.filter(function (e) { return e.date === today && !planned[e.staffId] && byId[e.staffId]; });
      var period = periodOf(today, st.payPeriod);
      var adj = store.all('adjustments');
      var pShifts = inRange(shifts, period.from, period.to), pEntries = inRange(entries, period.from, period.to);
      var totals = { hours: 0, total: 0, paid: 0, due: 0, lateCount: 0 };
      staff.forEach(function (s) {
        var r = payrollRow(s, period.from, period.to, pShifts, pEntries, adj, st, t);
        if (s.active !== '1' && r.hours === 0 && r.total === 0 && r.paid === 0) return;
        totals.hours += r.hours; totals.total += r.total; totals.paid += r.paid; totals.due += r.due; totals.lateCount += r.lateCount;
      });
      totals.hours = Math.round(totals.hours * 10) / 10;
      return {
        now: t, today: today, period: period, onShift: onShift, stale: stale, plan: plan, totals: totals,
        entries: todayEntries, unplanned: unplanned
      };
    }

    function payroll(from, to) {
      if (!isDate(from) || !isDate(to) || from > to) fail('Неверный период');
      if (diffDays(from, to) > 92) fail('Период — не больше трёх месяцев');
      var st = settings(), t = now();
      var shifts = inRange(store.all('shifts'), from, to), entries = inRange(store.all('entries'), from, to), adj = store.all('adjustments');
      var rows = [];
      store.all('staff').forEach(function (s) {
        var r = payrollRow(s, from, to, shifts, entries, adj, st, t);
        if (s.active !== '1' && r.hours === 0 && r.total === 0 && r.paid === 0 && !r.adjustments.length) return;
        rows.push(r);
      });
      rows.sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
      return { from: from, to: to, rows: rows, totals: payrollTotals(rows) };
    }

    /* ----- Действия API ----- */
    var actions = {
      info: function () {
        var st = settings();
        return { businessName: st.businessName, currency: st.currency, version: VERSION, demo: !!env.demo, ready: !!store.getPrivate('adminHash') };
      },

      login: function (req) {
        var pin = String(req.pin || '').replace(/\D/g, '');
        var list = throttleCheck('w');
        if (pin.length !== 6) fail('Код — 6 цифр');
        var h = pinHash(pin);
        var staff = store.all('staff').filter(function (s) { return s.pinHash === h; })[0];
        if (!staff) { throttleFail('w', list); fail('Неверный код. Проверьте цифры или спросите администратора', 'pin'); }
        if (staff.active !== '1') fail('Ваш доступ закрыт — спросите администратора', 'auth');
        var token = sign({ r: 'w', s: staff.id, v: String(staff.pinVersion), e: now() + 60 * 86400000 });
        return { token: token, role: 'worker', name: staff.name, worker: workerPayload(staff) };
      },

      adminLogin: function (req) {
        var loginOk = safeEqual(normLogin(req.login), adminLoginName());
        var kind = loginOk ? 'a' : 'ax';
        var list = throttleCheck(kind);
        if (!store.getPrivate('adminHash')) fail('Пароль ещё не задан: запустите функцию setup в Apps Script', 'setup');
        var passOk = checkAdminPassword(req.password);
        if (!loginOk || !passOk) {
          throttleFail(kind, list);
          fail('Неверный логин или пароль', 'password');
        }
        return { token: adminToken(), role: 'admin', name: settings().businessName };
      },

      /* --- работник --- */
      me: function (req) { return workerPayload(requireWorker(req)); },

      clockIn: function (req) {
        var staff = requireWorker(req), st = settings(), tz = tzOf(st), t = now();
        var oe = openEntryOf(staff.id, st);
        if (oe.open) fail('Смена уже идёт — с ' + localTime(parseMs(oe.open.inAt), tz));
        checkGeo(st, req.geo);
        store.insert('entries', {
          id: rid(), staffId: staff.id, staffName: staff.name, date: clockInDate(staff.id, t, tz), inAt: isoLocal(t, tz), outAt: '',
          source: 'worker', inGeo: geoStr(req.geo), outGeo: '', note: '', edited: ''
        });
        return workerPayload(staff);
      },

      clockOut: function (req) {
        var staff = requireWorker(req), st = settings(), tz = tzOf(st), t = now();
        var oe = openEntryOf(staff.id, st);
        if (!oe.open) fail('Открытой смены нет — сначала начните смену');
        var row = Object.assign({}, oe.open, { outAt: isoLocal(Math.max(t, parseMs(oe.open.inAt) + 60000), tz), outGeo: geoStr(req.geo) });
        store.update('entries', row.id, row);
        return workerPayload(staff);
      },

      myMonth: function (req) {
        var staff = requireWorker(req), st = settings(), t = now();
        var month = isMonth(req.month) ? req.month : localDate(t, tzOf(st)).slice(0, 7);
        var b = monthBounds(month);
        var shifts = inRange(store.all('shifts'), b.from, b.to), entries = inRange(store.all('entries'), b.from, b.to);
        var row = payrollRow(staff, b.from, b.to, shifts, entries, store.all('adjustments'), st, t);
        if (st.workerSeesMoney !== '1') {
          ['rate', 'base', 'bonus', 'fine', 'advance', 'payout', 'total', 'paid', 'due'].forEach(function (k) { delete row[k]; });
          row.adjustments = [];
        }
        return { month: month, from: b.from, to: b.to, row: row, settings: workerSettings(st) };
      },

      /* --- администратор: чтение --- */
      adminInit: function (req) {
        requireAdmin(req);
        var st = settings(), t = now();
        return {
          settings: publicSettings(st), staff: store.all('staff').map(publicStaff), now: t, today: localDate(t, tzOf(st)),
          demo: !!env.demo, canExport: typeof env.exportPayroll === 'function', version: VERSION, adminLogin: adminLoginName()
        };
      },
      dashboard: function (req) { requireAdmin(req); return dashboard(); },
      range: function (req) {
        requireAdmin(req);
        if (!isDate(req.from) || !isDate(req.to) || req.from > req.to) fail('Неверный период');
        var from = addDays(req.from, -1); // вчерашние ночные смены
        return {
          from: req.from, to: req.to,
          shifts: inRange(store.all('shifts'), from, req.to),
          entries: inRange(store.all('entries'), from, req.to),
          adjustments: inRange(store.all('adjustments'), req.from, req.to),
          staff: store.all('staff').map(publicStaff), now: now()
        };
      },
      payroll: function (req) { requireAdmin(req); return payroll(req.from, req.to); },

      /* --- администратор: сотрудники --- */
      saveStaff: function (req) {
        requireAdmin(req);
        var input = req.staff || {};
        var name = str(input.name, 60);
        if (!name) fail('Укажите имя');
        var payType = PAY_TYPES[input.payType] ? input.payType : 'hour';
        var rate = num(input.rate);
        if (rate < 0 || rate > 100000000) fail('Неверная ставка');
        var color = /^#[0-9a-fA-F]{6}$/.test(input.color || '') ? input.color : COLORS[store.all('staff').length % COLORS.length];
        var fields = { name: name, position: str(input.position, 60), phone: str(input.phone, 30), payType: payType, rate: String(rate), color: color, note: str(input.note, 300) };
        // «Работает с»: с этой даты считается оклад. Пусто у старых записей — без ограничения.
        var startDate = str(input.startDate);
        if (startDate && !isDate(startDate)) fail('Неверная дата «Работает с»');
        if ('teamId' in input && teamsOn()) fields.teamId = knownTeam(input.teamId);
        if (input.id) {
          var cur = findStaff(input.id);
          if (!cur) fail('Сотрудник не найден');
          if (input.startDate !== undefined) fields.startDate = startDate;
          var row = Object.assign({}, cur, fields);
          store.update('staff', row.id, row);
          return { staff: publicStaff(row) };
        }
        var p = uniquePin(), tz = tzOf();
        fields.startDate = startDate || localDate(now(), tz);
        var fresh = Object.assign({ id: rid(), active: '1', pinHash: p.hash, pinVersion: '1', createdAt: isoLocal(now(), tz), archivedAt: '', teamId: '' }, fields);
        store.insert('staff', fresh);
        return { staff: publicStaff(fresh), pin: p.pin };
      },
      resetPin: function (req) {
        requireAdmin(req);
        var cur = findStaff(req.id);
        if (!cur) fail('Сотрудник не найден');
        var p = uniquePin();
        var row = Object.assign({}, cur, { pinHash: p.hash, pinVersion: String(num(cur.pinVersion) + 1) });
        store.update('staff', row.id, row);
        return { staff: publicStaff(row), pin: p.pin };
      },
      archiveStaff: function (req) {
        requireAdmin(req);
        var cur = findStaff(req.id);
        if (!cur) fail('Сотрудник не найден');
        var row = Object.assign({}, cur, { active: req.active ? '1' : '0' });
        if (!req.active) row.pinVersion = String(num(cur.pinVersion) + 1); // выкинуть из кабинета
        // «В архиве с»: по эту дату включительно считается оклад; при возврате из архива — пусто.
        // Повторная архивация не сдвигает уже записанную дату.
        if (req.active) row.archivedAt = '';
        else if (!(cur.active !== '1' && isDate(cur.archivedAt))) row.archivedAt = localDate(now(), tzOf());
        store.update('staff', row.id, row);
        return { staff: publicStaff(row) };
      },

      /* --- администратор: команды --- */
      // Создать или изменить команду. Состав (всё необязательно): members — полный список, кого нет — выходит;
      // add / remove — только изменения (так правка с устаревшим списком не выкинет людей, добавленных с другого устройства)
      saveTeam: function (req) {
        requireAdmin(req);
        if (!teamsOn()) fail(TEAMS_OFF);
        var input = req.team || {};
        var name = str(input.name, 40);
        if (!name) fail('Укажите название команды');
        var list = parseTeams(settings().teams), id = str(input.id), idx = -1, i;
        if (id) {
          for (i = 0; i < list.length; i++) if (list[i].id === id) idx = i;
          if (idx < 0) fail('Команда не найдена — обновите страницу');
        }
        for (i = 0; i < list.length; i++) {
          if (i !== idx && list[i].name.toLowerCase() === name.toLowerCase()) fail('Команда «' + list[i].name + '» уже есть');
        }
        if (idx < 0 && list.length >= MAX_TEAMS) fail('Не больше ' + MAX_TEAMS + ' команд');
        var team = {
          id: idx >= 0 ? id : rid(8), name: name,
          color: isColor(input.color) ? input.color : (idx >= 0 ? list[idx].color : COLORS[list.length % COLORS.length])
        };
        // Все проверки состава — до первой записи
        var changes = [];
        if (req.members !== undefined || req.add !== undefined || req.remove !== undefined) {
          var staff = store.all('staff'), byId = {};
          staff.forEach(function (s) { byId[s.id] = s; });
          var idSet = function (arr) {
            if (arr === undefined) return null;
            if (!Array.isArray(arr)) fail('Неверный состав команды');
            var set = {};
            arr.forEach(function (m) { m = String(m); if (!byId[m]) fail('Сотрудник не найден — обновите страницу'); set[m] = 1; });
            return set;
          };
          var want = idSet(req.members), add = idSet(req.add), remove = idSet(req.remove);
          staff.forEach(function (s) {
            var inTeam = s.teamId === team.id, next = inTeam;
            if (want) next = !!want[s.id];
            if (add && add[s.id]) next = true;
            if (remove && remove[s.id]) next = false;
            if (next !== inTeam) changes.push(Object.assign({}, s, { teamId: next ? team.id : '' }));
          });
        }
        if (idx >= 0) list[idx] = team; else list.push(team);
        setSetting('teams', JSON.stringify(list));
        changes.forEach(function (row) { store.update('staff', row.id, row); });
        return { team: team, settings: publicSettings(settings()), staff: store.all('staff').map(publicStaff) };
      },
      // Удалить команду: сотрудники остаются, просто без команды
      deleteTeam: function (req) {
        requireAdmin(req);
        if (!teamsOn()) fail(TEAMS_OFF);
        var id = str(req.id);
        if (!id) fail('Команда не найдена');
        var list = parseTeams(settings().teams);
        var rest = list.filter(function (t) { return t.id !== id; });
        if (rest.length !== list.length) setSetting('teams', JSON.stringify(rest));
        store.all('staff').forEach(function (s) {
          if (s.teamId === id) store.update('staff', s.id, Object.assign({}, s, { teamId: '' }));
        });
        return { id: id, settings: publicSettings(settings()), staff: store.all('staff').map(publicStaff) };
      },

      /* --- администратор: график --- */
      saveShift: function (req) {
        requireAdmin(req);
        var st = settings(), input = req.shift || {};
        var sh = cleanShift(input, st);
        if (input.id) {
          var exists = store.all('shifts').some(function (s) { return s.id === input.id; });
          if (!exists) fail('Смена не найдена — обновите страницу');
          sh.id = input.id;
          store.update('shifts', sh.id, sh);
        } else {
          sh.id = rid();
          store.insert('shifts', sh);
        }
        return { shift: sh };
      },
      deleteShift: function (req) {
        requireAdmin(req);
        var exists = store.all('shifts').some(function (s) { return s.id === req.id; });
        if (exists) store.remove('shifts', req.id);
        return { id: req.id };
      },
      copyWeek: function (req) {
        requireAdmin(req);
        if (!isDate(req.from) || !isDate(req.to)) fail('Неверные недели');
        var from = mondayOf(req.from), to = mondayOf(req.to), shift = diffDays(from, to);
        if (shift === 0) fail('Это та же неделя');
        // staffIds (необязательно) — копировать и заменять смены только этих сотрудников (выбрана команда)
        var only = null;
        if (req.staffIds !== undefined) {
          if (!Array.isArray(req.staffIds)) fail('Неверный список сотрудников');
          only = {};
          req.staffIds.forEach(function (id) { only[String(id)] = 1; });
        }
        var all = store.all('shifts').filter(function (s) { return !only || only[s.staffId]; });
        var source = all.filter(function (s) { return s.date >= from && s.date <= addDays(from, 6); });
        if (!source.length) fail(only ? 'У этой команды на неделе-образце нет смен' : 'На неделе-образце нет смен');
        var target = all.filter(function (s) { return s.date >= to && s.date <= addDays(to, 6); });
        var removed = [];
        if (req.replace && target.length) {
          removed = target.map(function (s) { return s.id; });
          store.removeMany('shifts', removed);
          target = [];
        }
        var key = function (s) { return s.staffId + '|' + s.date + '|' + s.start + '|' + s.end; };
        var have = {};
        target.forEach(function (s) { have[key(s)] = 1; });
        var staffById = {};
        store.all('staff').forEach(function (s) { staffById[s.id] = s; });
        var fresh = [];
        source.forEach(function (s) {
          var st = staffById[s.staffId];
          if (!st || st.active !== '1') return;
          var copy = { id: rid(), staffId: s.staffId, staffName: st.name, date: addDays(s.date, shift), start: s.start, end: s.end, breakMin: s.breakMin, note: s.note };
          if (have[key(copy)]) return;
          have[key(copy)] = 1;
          fresh.push(copy);
        });
        if (fresh.length) store.insertMany('shifts', fresh);
        return { shifts: fresh, removed: removed };
      },

      /* --- администратор: табель --- */
      saveEntry: function (req) {
        requireAdmin(req);
        var st = settings(), tz = tzOf(st), input = req.entry || {};
        var staff = findStaff(str(input.staffId));
        if (!staff) fail('Сотрудник не найден');
        if (!isDate(input.date)) fail('Неверная дата');
        if (!isTime(input.inTime)) fail('Укажите время прихода');
        if (input.outTime && !isTime(input.outTime)) fail('Время ухода — в формате ЧЧ:ММ');
        var inMs = toUtcMs(input.date, input.inTime, tz);
        var outAt = '';
        if (input.outTime) {
          var outMs = toUtcMs(input.date, input.outTime, tz);
          if (outMs <= inMs) outMs += 86400000;
          if (outMs - inMs > 24 * 3600000) fail('Смена длиннее суток');
          outAt = isoLocal(outMs, tz);
        }
        if (inMs > now() + 5 * 60000) fail('Приход не может быть в будущем');
        var fields = { staffId: staff.id, staffName: staff.name, date: input.date, inAt: isoLocal(inMs, tz), outAt: outAt, note: str(input.note, 200), edited: '1' };
        var row;
        if (input.id) {
          var cur = store.all('entries').filter(function (e) { return e.id === input.id; })[0];
          if (!cur) fail('Отметка не найдена — обновите страницу');
          row = Object.assign({}, cur, fields);
          store.update('entries', row.id, row);
        } else {
          row = Object.assign({ id: rid(), source: 'admin', inGeo: '', outGeo: '' }, fields);
          store.insert('entries', row);
        }
        return { entry: row };
      },
      deleteEntry: function (req) {
        requireAdmin(req);
        var exists = store.all('entries').some(function (e) { return e.id === req.id; });
        if (exists) store.remove('entries', req.id);
        return { id: req.id };
      },
      // Пакет отметок одним запросом (окно «Смены сотрудника», контракт C-CORE-3): всё или ничего.
      // Сначала проверяем каждый элемент, и только потом — одна запись insertMany. Ошибка до записи
      // не оставляет в хранилище ничего: lock в облаке и в листах уже записанное не откатывает.
      // Правила — как у saveEntry, но уход обязателен и тоже не в будущем, а время не пересекается
      // ни с сохранёнными отметками сотрудника, ни с другими отметками этого же пакета.
      saveEntries: function (req) {
        requireAdmin(req);
        var list = req.entries;
        if (!Array.isArray(list) || !list.length) fail('Нет смен для сохранения');
        if (list.length > 62) fail('За один раз — не больше 62 смен');
        var st = settings(), tz = tzOf(st), t = now(), latest = t + 5 * 60000;
        // Ошибка называет день: «18 ноября: уход не может быть в будущем»
        function stop(date, reason) { fail(dayLabel(date) + ': ' + reason); }
        var staffById = Object.create(null);
        store.all('staff').forEach(function (s) { staffById[s.id] = s; });
        // Занятое время сотрудника — интервалы [начало, конец). У незакрытой отметки конец — сейчас,
        // но не раньше прихода + 1 мин. Отметку с испорченным руками временем сравнить не с чем —
        // её исправляют в табеле. Проверенные отметки пакета добавляются сюда же.
        var allEntries = null, busy = Object.create(null);
        function busyOf(staffId) {
          if (busy[staffId]) return busy[staffId];
          if (!allEntries) allEntries = store.all('entries');
          // Смены графика сотрудника — чтобы отличить «сейчас на смене» от забытой незакрытой отметки
          var mine = store.all('shifts').filter(function (sh) { return sh.staffId === staffId; });
          var spans = [];
          allEntries.forEach(function (e) {
            if (e.staffId !== staffId) return;
            var a = stampMs(e.inAt), b;
            if (e.outAt) b = stampMs(e.outAt);
            // Забытая незакрытая отметка занимает только минуту прихода, иначе она закрыла бы
            // для пакета все дни от прихода до сегодня. Идущая сейчас смена занимает время до «сейчас»
            else b = entryStale(e, mine, st, t) ? a + 60000 : Math.max(t, a + 60000);
            if (isFinite(a) && isFinite(b)) spans.push({ start: a, end: b });
          });
          busy[staffId] = spans;
          return spans;
        }
        var rows = [];
        for (var i = 0; i < list.length; i++) {
          var input = list[i] || {};
          var date = input.date;
          // Дата должна существовать: 2026-02-30 проходит шаблон, но addDays превращает её в 2 марта
          if (!isDate(date) || addDays(date, 0) !== date) fail('Неверная дата');
          var sid = str(input.staffId), staff = staffById[sid];
          if (!staff) stop(date, 'сотрудник не найден');
          if (!isTime(input.inTime)) stop(date, 'укажите время прихода');
          if (!input.outTime) stop(date, 'укажите время ухода');
          if (!isTime(input.outTime)) stop(date, 'время ухода — в формате ЧЧ:ММ');
          var inMs = toUtcMs(date, input.inTime, tz), outMs = toUtcMs(date, input.outTime, tz);
          if (outMs <= inMs) outMs += 86400000; // ночная смена — уход на следующие сутки
          if (outMs - inMs > 24 * 3600000) stop(date, 'смена длиннее суток');
          if (inMs > latest) stop(date, 'приход не может быть в будущем');
          if (outMs > latest) stop(date, 'уход не может быть в будущем');
          var spans = busyOf(staff.id);
          for (var j = 0; j < spans.length; j++) {
            if (inMs < spans[j].end && spans[j].start < outMs) stop(date, 'время пересекается с другой отметкой');
          }
          spans.push({ start: inMs, end: outMs });
          // Те же поля, что у новой отметки из saveEntry
          rows.push({
            id: rid(), source: 'admin', inGeo: '', outGeo: '',
            staffId: staff.id, staffName: staff.name, date: date, inAt: isoLocal(inMs, tz), outAt: isoLocal(outMs, tz),
            note: str(input.note, 200), edited: '1'
          });
        }
        store.insertMany('entries', rows);
        return { entries: rows };
      },
      // Приход за сотрудника с «Главной» (контракт C-CORE-4). Админ вводит только время: дата — сегодня
      // по поясу компании, а время «впереди» больше чем на 5 минут — это вчерашний вечер.
      // Дата отметки — как у прихода с телефона (clockInDate): ночная смена после полуночи → дата смены.
      adminClockIn: function (req) {
        requireAdmin(req);
        var st = settings(), tz = tzOf(st), t = now();
        var staff = findStaff(str(req.staffId));
        if (!staff) fail('Сотрудник не найден');
        if (staff.active !== '1') fail('Сотрудник в архиве');
        if (!req.time) fail('Укажите время прихода');
        if (!isTime(req.time)) fail('Время прихода — в формате ЧЧ:ММ');
        var inMs = toUtcMs(localDate(t, tz), req.time, tz);
        if (inMs > t + 5 * 60000) inMs -= 86400000;
        var oe = openEntryOf(staff.id, st);
        if (oe.open) fail('Смена уже идёт — с ' + localTime(parseMs(oe.open.inAt), tz));
        // Новая смена занимает время от прихода до «сейчас» (но не меньше минуты) — как незакрытая
        // отметка в saveEntries. Она не должна задевать ни одну закрытую отметку сотрудника:
        // ни ту, внутрь которой попал приход, ни ту, что целиком лежит между приходом и «сейчас».
        // Отметку с испорченным руками временем сравнить не с чем — её исправляют в табеле.
        var busyEnd = Math.max(t, inMs + 60000);
        store.all('entries').forEach(function (e) {
          if (e.staffId !== staff.id || !e.outAt) return;
          var a = stampMs(e.inAt), b = stampMs(e.outAt);
          if (isFinite(a) && isFinite(b) && inMs < b && a < busyEnd) fail('Время пересекается с другой отметкой');
        });
        var row = {
          id: rid(), staffId: staff.id, staffName: staff.name, date: clockInDate(staff.id, inMs, tz), inAt: isoLocal(inMs, tz), outAt: '',
          source: 'admin', inGeo: '', outGeo: '', note: str(req.note, 200), edited: '1'
        };
        store.insert('entries', row);
        return { entry: row };
      },
      // Закрыть смену за сотрудника (контракт C-CORE-5). Уход — на местную дату ПРИХОДА, а если он
      // не позже прихода — на следующие сутки. Дата и время прихода не меняются: ночная отметка
      // с датой смены «вчера» и приходом после полуночи остаётся как была.
      closeEntry: function (req) {
        requireAdmin(req);
        var st = settings(), tz = tzOf(st), t = now();
        var id = str(req.id);
        var cur = id ? store.all('entries').filter(function (e) { return e.id === id; })[0] : null;
        if (!cur) fail('Отметка не найдена — обновите страницу');
        if (cur.outAt) fail('Смена уже закрыта');
        var inMs = stampMs(cur.inAt);
        if (!isFinite(inMs)) fail('Время прихода не читается — исправьте отметку в табеле');
        if (!req.time) fail('Укажите время ухода');
        if (!isTime(req.time)) fail('Время ухода — в формате ЧЧ:ММ');
        var outMs = toUtcMs(localDate(inMs, tz), req.time, tz);
        if (outMs <= inMs) outMs += 86400000;
        if (outMs - inMs > 24 * 3600000) fail('Смена длиннее суток');
        if (outMs > t + 5 * 60000) fail('Уход не может быть в будущем — проверьте время');
        var fields = { outAt: isoLocal(outMs, tz), edited: '1' };
        if (req.note !== undefined && req.note !== null) fields.note = str(req.note, 200);
        var row = Object.assign({}, cur, fields);
        store.update('entries', row.id, row);
        return { entry: row };
      },

      /* --- администратор: деньги --- */
      saveAdjustment: function (req) {
        requireAdmin(req);
        var input = req.adjustment || {};
        var staff = findStaff(str(input.staffId));
        if (!staff) fail('Сотрудник не найден');
        if (!ADJ_TYPES[input.type]) fail('Неизвестный тип начисления');
        if (!isDate(input.date)) fail('Неверная дата');
        var amount = Math.round(num(input.amount));
        if (!(amount > 0)) fail('Сумма должна быть больше нуля');
        var fields = { staffId: staff.id, staffName: staff.name, date: input.date, type: input.type, amount: String(amount), note: str(input.note, 200) };
        var row;
        if (input.id) {
          var cur = store.all('adjustments').filter(function (a) { return a.id === input.id; })[0];
          if (!cur) fail('Запись не найдена');
          row = Object.assign({}, cur, fields);
          store.update('adjustments', row.id, row);
        } else {
          row = Object.assign({ id: rid(), createdAt: isoLocal(now(), tzOf()) }, fields);
          store.insert('adjustments', row);
        }
        return { adjustment: row };
      },
      deleteAdjustment: function (req) {
        requireAdmin(req);
        var exists = store.all('adjustments').some(function (a) { return a.id === req.id; });
        if (exists) store.remove('adjustments', req.id);
        return { id: req.id };
      },
      payOut: function (req) {
        requireAdmin(req);
        var staff = findStaff(req.staffId);
        if (!staff) fail('Сотрудник не найден');
        if (!isDate(req.from) || !isDate(req.to)) fail('Неверный период');
        var amount = Math.round(num(req.amount));
        if (!(amount > 0)) fail('Сумма должна быть больше нуля');
        var tz = tzOf(), t = now();
        var row = {
          id: rid(), staffId: staff.id, staffName: staff.name, date: req.to, type: 'payout', amount: String(amount),
          note: str(req.note, 200) || ('Выплата за ' + req.from + ' — ' + req.to + ', выдано ' + localDate(t, tz)),
          createdAt: isoLocal(t, tz)
        };
        store.insert('adjustments', row);
        return { adjustment: row, payroll: payroll(req.from, req.to) };
      },

      /* --- администратор: настройки --- */
      saveSettings: function (req) {
        requireAdmin(req);
        var input = req.settings || {};
        var clean = {};
        if ('businessName' in input) { clean.businessName = str(input.businessName, 60) || DEFAULTS.businessName; }
        if ('currency' in input) { clean.currency = str(input.currency, 10) || DEFAULTS.currency; }
        if ('tzOffset' in input) { var tz = Math.round(num(input.tzOffset)); if (tz < -720 || tz > 840) fail('Неверный часовой пояс'); clean.tzOffset = String(tz); }
        if ('lateGrace' in input) clean.lateGrace = String(Math.max(0, Math.min(180, Math.round(num(input.lateGrace)))));
        if ('roundMinutes' in input) { var r = Math.round(num(input.roundMinutes)); clean.roundMinutes = String([0, 5, 10, 15, 30].indexOf(r) >= 0 ? r : 0); }
        if ('hoursSource' in input) clean.hoursSource = ['actual', 'plan', 'mixed'].indexOf(input.hoursSource) >= 0 ? input.hoursSource : 'actual';
        if ('deductBreak' in input) clean.deductBreak = input.deductBreak === '1' || input.deductBreak === true ? '1' : '0';
        if ('workerSeesMoney' in input) clean.workerSeesMoney = input.workerSeesMoney === '1' || input.workerSeesMoney === true ? '1' : '0';
        if ('payPeriod' in input) clean.payPeriod = input.payPeriod === 'half' ? 'half' : 'month';
        if ('staleHours' in input) clean.staleHours = String(Math.max(4, Math.min(48, Math.round(num(input.staleHours)))));
        if ('geoRadius' in input) clean.geoRadius = String(Math.max(0, Math.min(20000, Math.round(num(input.geoRadius)))));
        if ('geoLat' in input) { var la = str(input.geoLat); if (la !== '' && (Math.abs(num(la)) > 90)) fail('Неверная широта'); clean.geoLat = la === '' ? '' : String(num(la)); }
        if ('geoLng' in input) { var lo = str(input.geoLng); if (lo !== '' && (Math.abs(num(lo)) > 180)) fail('Неверная долгота'); clean.geoLng = lo === '' ? '' : String(num(lo)); }
        if ('templates' in input) {
          var list = Array.isArray(input.templates) ? input.templates : parseTemplates(String(input.templates));
          clean.templates = JSON.stringify(parseTemplates(JSON.stringify(list)));
        }
        Object.keys(clean).forEach(function (k) { setSetting(k, clean[k]); });
        return { settings: publicSettings(settings()) };
      },
      // Сменить логин и/или пароль администратора (нужен текущий пароль). Старые входы в админку сбрасываются.
      changeCredentials: function (req) {
        requireAdmin(req);
        if (!checkAdminPassword(req.oldPassword)) fail('Текущий пароль неверный', 'password');
        var newLogin = normLogin(req.newLogin), newPassword = String(req.newPassword || '');
        var loginChanged = newLogin !== '' && newLogin !== adminLoginName();
        if (!loginChanged && !newPassword) fail('Укажите новый логин или новый пароль');
        if (newPassword && newPassword.length < 6) fail('Пароль — минимум 6 символов');
        // Все проверки — до первой записи: иначе логин уже сменён, а пароль отклонён (облако теряет вход)
        if (newPassword.length > 128) fail('Пароль — не длиннее 128 символов');
        if (loginChanged) setAdminLogin(newLogin);
        if (newPassword) setAdminPassword(newPassword);
        return { token: adminToken(), login: adminLoginName() };
      },
      // Снять блокировку входа после неверных попыток (сотрудники и админ)
      resetLoginLocks: function (req) {
        requireAdmin(req);
        LOCK_KEYS.forEach(function (k) { store.setPrivate(k, '[]'); });
        return { ok: true };
      },
      exportSheet: function (req) {
        requireAdmin(req);
        if (typeof env.exportPayroll !== 'function') fail('Выгрузка листом работает только с Google-таблицей');
        var data = payroll(req.from, req.to);
        // staffIds и label (необязательно) — лист только по выбранной команде, её название — в имени листа
        if (req.staffIds !== undefined) {
          if (!Array.isArray(req.staffIds)) fail('Неверный список сотрудников');
          var only = {};
          req.staffIds.forEach(function (id) { only[String(id)] = 1; });
          data.rows = data.rows.filter(function (r) { return only[r.staffId]; });
          data.totals = payrollTotals(data.rows);
        }
        data.label = str(req.label, 40).replace(/[\[\]*?\/\\:'"]/g, '');
        return env.exportPayroll(data, settings());
      },
      // Все данные компании одним объектом (кнопка «Скачать все данные»). Хеши кодов входа не отдаём.
      exportAll: function (req) {
        requireAdmin(req);
        var st = settings();
        return {
          exportedAt: isoLocal(now(), tzOf(st)),
          businessName: st.businessName,
          settings: st,
          staff: store.all('staff').map(function (s) { var row = Object.assign({}, s); delete row.pinHash; return row; }),
          shifts: store.all('shifts'),
          entries: store.all('entries'),
          adjustments: store.all('adjustments')
        };
      }
    };

    var WRITES = {
      login: 1, adminLogin: 1, clockIn: 1, clockOut: 1, saveStaff: 1, resetPin: 1, archiveStaff: 1, saveShift: 1, deleteShift: 1,
      copyWeek: 1, saveEntry: 1, deleteEntry: 1, saveAdjustment: 1, deleteAdjustment: 1, payOut: 1, saveSettings: 1, changeCredentials: 1, exportSheet: 1,
      saveEntries: 1, saveTeam: 1, deleteTeam: 1,
      adminClockIn: 1, closeEntry: 1,
      resetLoginLocks: 1
    };

    function handle(req) {
      req = req || {};
      try {
        var fn = actions.hasOwnProperty(req.action) ? actions[req.action] : null;
        if (!fn) fail('Неизвестное действие', 'bad');
        var run = function () { return fn(req); };
        var data = WRITES[req.action] ? store.lock(run) : run();
        return { ok: true, data: data };
      } catch (e) {
        if (e && e.isApp) return { ok: false, error: e.message, code: e.code };
        return { ok: false, error: 'Ошибка на сервере: ' + (e && e.message ? e.message : String(e)), code: 'server' };
      }
    }

    return {
      handle: handle,
      settings: settings,
      setSetting: setSetting,
      setAdminPassword: setAdminPassword,
      setAdminLogin: setAdminLogin,
      adminLoginName: adminLoginName,
      generatePassword: generatePassword,
      rid: rid,
      isReady: function () { return !!store.getPrivate('adminHash'); },
      // Для облачного сервера: проверить токен админа и пароль без вызова действия
      verifyAdminToken: function (token) {
        try { requireAdmin({ token: token }); return true; } catch (e) { return false; }
      },
      checkAdminPassword: checkAdminPassword,
      // Медленный хеш с солью (как у пароля) — им сервер хранит код восстановления
      passwordHash: passwordHash
    };
  }

  // Хранилище в памяти (демо в браузере и тесты). persist(data) вызывается после каждой записи.
  function memoryStore(data, persist) {
    data = data || {};
    data.tables = data.tables || {};
    data.priv = data.priv || {};
    Object.keys(SCHEMA).forEach(function (t) { data.tables[t] = data.tables[t] || []; });
    var save = function () { if (persist) persist(data); };
    var copy = function (r) { return Object.assign({}, r); };
    return {
      data: data,
      all: function (t) { return data.tables[t].map(copy); },
      insert: function (t, row) { data.tables[t].push(copy(row)); save(); return row; },
      insertMany: function (t, rows) { rows.forEach(function (r) { data.tables[t].push(copy(r)); }); save(); },
      update: function (t, id, row) {
        var list = data.tables[t];
        for (var i = 0; i < list.length; i++) if (list[i].id === id) { list[i] = copy(row); save(); return row; }
        return row;
      },
      remove: function (t, id) { data.tables[t] = data.tables[t].filter(function (r) { return r.id !== id; }); save(); },
      removeMany: function (t, ids) { var set = {}; ids.forEach(function (i) { set[i] = 1; }); data.tables[t] = data.tables[t].filter(function (r) { return !set[r.id]; }); save(); },
      getPrivate: function (k) { return data.priv.hasOwnProperty(k) ? data.priv[k] : null; },
      setPrivate: function (k, v) { data.priv[k] = String(v); save(); },
      lock: function (fn) { return fn(); }
    };
  }

  return {
    VERSION: VERSION,
    SCHEMA: SCHEMA,
    memoryStore: memoryStore,
    DEFAULTS: DEFAULTS,
    COLORS: COLORS,
    createCore: createCore,
    staffDays: staffDays,
    payrollRow: payrollRow,
    entryStale: entryStale,
    parseTemplates: parseTemplates,
    util: {
      pad: pad, num: num, isDate: isDate, isTime: isTime, isMonth: isMonth,
      localDate: localDate, localTime: localTime, localMinutes: localMinutes, toUtcMs: toUtcMs, isoLocal: isoLocal, parseMs: parseMs, stampMs: stampMs,
      addDays: addDays, dayIndex: dayIndex, mondayOf: mondayOf, daysInMonth: daysInMonth, monthBounds: monthBounds,
      eachDay: eachDay, diffDays: diffDays, periodOf: periodOf, shiftSpan: shiftSpan, shiftHours: shiftHours,
      dayLabel: dayLabel,
      distanceM: distanceM, sha256Hex: function (s) { return hex(sha256(utf8Bytes(s))); },
      b64urlEncode: function (s) { return b64url(utf8Bytes(s)); },
      b64urlDecode: function (s) { var b = b64urlDecode(String(s)); return b ? bytesToUtf8(b) : null; }
    }
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SmenaCore;


/* =====================================================================
 * «Смена» — сервер в Google Apps Script.
 * Выше — ядро SmenaCore (тот же файл, что работает в демо на сайте).
 * Ниже — хранение в листах этой таблицы и веб-приложение (doPost).
 *
 * Как запустить (один раз):
 *   1. Сохранить проект. Вверху выбрать функцию setup → «Выполнить» → разрешить доступ.
 *      В журнале появится пароль администратора.
 *   2. «Начать развертывание» → «Новое развертывание» → «Веб-приложение»,
 *      запуск от имени «Я», доступ «Все» → скопировать ссылку и вставить на сайте «Смены».
 * Забыли пароль или вход закрыт после неверных попыток — запустите resetPassword.
 * Обновили код — «Начать развертывание» → «Управление развертываниями» → карандаш → «Новая версия».
 * ===================================================================== */

var SMENA_PREFIX = 'smena_';

function sheetStore_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var cache = {};

  // Колонки, которых не было в первой версии (staff: с 15-й — teamId). На старом листе в этом столбце может стоять
  // своя колонка владельца — такой столбец не читаем и не пишем (команды тогда выключены, см. hasColumn в ядре).
  // Когда наш заголовок встал на место, ширину запоминаем в свойствах: дальше владелец может переименовать заголовок
  var ADDED_FROM = { staff: 14 };
  function usableWidth(t, sch, head) {
    var from = ADDED_FROM[t], n = sch.cols.length;
    if (from === undefined || props.getProperty(SMENA_PREFIX + 'width_' + t) === String(n)) return n;
    for (var j = from; j < n; j++) if (head[j] && head[j] !== sch.heads[j]) return j;
    return n;
  }
  function prepare(sh, sch) {
    var n = sch.cols.length;
    sh.getRange(1, 1, sh.getMaxRows(), n).setNumberFormat('@');
    sh.getRange(1, 1, 1, n).setValues([sch.heads]).setFontWeight('bold').setBackground('#15171c').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  function sheetOf(t) {
    var sch = SmenaCore.SCHEMA[t];
    var sh = ss.getSheetByName(sch.title);
    if (!sh) { sh = ss.insertSheet(sch.title); prepare(sh, sch); }
    return sh;
  }
  // Строка заголовка стёрта (лист очистили целиком) или короче схемы (в новой версии добавились колонки):
  // дописываем недостающие названия из SCHEMA, свои названия владельца не трогаем.
  // Если в первой строке нет ни одного знакомого названия — это не заголовок (строку заголовка удалили
  // и вверх поднялись данные): такую строку не трогаем, чтобы не вписать названия в чужую запись
  // n — сколько колонок наши (см. usableWidth). Возвращает true, если первая строка — наш заголовок (был или дописан)
  function repairHead(sh, sch, head, n) {
    var first = -1, filled = false, known = false;
    for (var j = 0; j < n; j++) {
      if (!head[j]) { if (first < 0) first = j; }
      else { filled = true; if (head[j] === sch.heads[j]) known = true; }
    }
    if (first < 0) return known;
    if (filled && !known) return false;
    var heads = sch.heads.slice(0, n).map(function (h, k) { return head[k] || h; });
    sh.getRange(1, first + 1, sh.getMaxRows(), n - first).setNumberFormat('@');
    sh.getRange(1, 1, 1, n).setValues([heads]).setFontWeight('bold').setBackground('#15171c').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    return true;
  }
  function load(t) {
    if (cache[t]) return cache[t];
    var sh = sheetOf(t), sch = SmenaCore.SCHEMA[t], n = sch.cols.length;
    // Владелец мог удалить пустые столбцы справа — без них чтение диапазона шире листа падает
    var mc = sh.getMaxColumns();
    if (mc < n) sh.insertColumnsAfter(mc, n - mc);
    var last = sh.getLastRow(), rows = [];
    // Читаем вместе с заголовком — проверка заголовка не стоит лишнего обращения к таблице
    var values = last > 0 ? sh.getRange(1, 1, last, n).getDisplayValues() : [];
    var head = values[0] || [], width = usableWidth(t, sch, head);
    var ours = repairHead(sh, sch, head, width);
    if (ADDED_FROM[t] !== undefined && width === n && ours && props.getProperty(SMENA_PREFIX + 'width_' + t) !== String(n)) {
      props.setProperty(SMENA_PREFIX + 'width_' + t, String(n));
    }
    for (var i = 1; i < values.length; i++) {
      var v = values[i];
      if (!v[0]) continue;
      var o = { _row: i + 1 };
      for (var j = 0; j < n; j++) o[sch.cols[j]] = j < width ? String(v[j]) : '';
      rows.push(o);
    }
    cache[t] = { sheet: sh, rows: rows, width: width };
    return cache[t];
  }
  // Пишем только свои колонки: чужой столбец владельца (см. usableWidth) не трогаем
  function toValues(t, row) {
    return SmenaCore.SCHEMA[t].cols.slice(0, load(t).width).map(function (c) { return row[c] === undefined || row[c] === null ? '' : String(row[c]); });
  }
  function clean(o) { var c = {}; for (var k in o) if (k !== '_row') c[k] = o[k]; return c; }
  function writeRows(sh, startRow, values) {
    var need = startRow + values.length - 1;
    var max = sh.getMaxRows();
    if (need > max) sh.insertRowsAfter(max, Math.max(need - max, 200));
    sh.getRange(startRow, 1, values.length, values[0].length).setNumberFormat('@').setValues(values);
  }
  function find(t, id) {
    var c = load(t);
    for (var i = 0; i < c.rows.length; i++) if (c.rows[i].id === id) return c.rows[i];
    return null;
  }

  return {
    // Лист есть и заголовок в порядке (load создаёт лист и чинит заголовок)
    ensure: function (t) { return load(t).sheet; },
    // Есть ли у листа место под колонку (см. usableWidth) — по нему ядро включает команды
    hasColumn: function (t, col) { return SmenaCore.SCHEMA[t].cols.indexOf(col) < load(t).width; },
    all: function (t) { return load(t).rows.map(clean); },
    // Данные — не выше второй строки: первая всегда под заголовком
    insert: function (t, row) {
      var c = load(t), r = Math.max(c.sheet.getLastRow() + 1, 2);
      writeRows(c.sheet, r, [toValues(t, row)]);
      var o = clean(row); o._row = r; c.rows.push(o);
      return row;
    },
    insertMany: function (t, rows) {
      if (!rows.length) return;
      var c = load(t), r = Math.max(c.sheet.getLastRow() + 1, 2);
      writeRows(c.sheet, r, rows.map(function (x) { return toValues(t, x); }));
      rows.forEach(function (x, i) { var o = clean(x); o._row = r + i; c.rows.push(o); });
    },
    update: function (t, id, row) {
      var cur = find(t, id);
      if (!cur) return row;
      var c = load(t);
      writeRows(c.sheet, cur._row, [toValues(t, row)]);
      var o = clean(row); o._row = cur._row;
      c.rows[c.rows.indexOf(cur)] = o;
      return row;
    },
    remove: function (t, id) {
      var cur = find(t, id);
      if (!cur) return;
      load(t).sheet.deleteRow(cur._row);
      delete cache[t];
    },
    removeMany: function (t, ids) {
      var c = load(t), set = {};
      ids.forEach(function (i) { set[i] = 1; });
      var rowsToDelete = c.rows.filter(function (r) { return set[r.id]; }).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
      rowsToDelete.forEach(function (r) { c.sheet.deleteRow(r); });
      delete cache[t];
    },
    getPrivate: function (k) { return props.getProperty(SMENA_PREFIX + k); },
    setPrivate: function (k, v) { props.setProperty(SMENA_PREFIX + k, String(v)); },
    lock: function (fn) {
      var lock = LockService.getScriptLock();
      lock.waitLock(25000);
      try { cache = {}; return fn(); }
      finally {
        // Сначала отправить записи из буфера в таблицу и только потом снять блокировку:
        // иначе следующий запрос прочтёт старые номера строк и запишет поверх или удалит чужую строку
        try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
      }
    }
  };
}

// Случайные байты: из UUID v4 берём только полностью случайные части
function randomBytes_(n) {
  var out = [];
  while (out.length < n) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    hex = hex.slice(0, 12) + hex.slice(14, 16) + hex.slice(18);
    for (var i = 0; i + 1 < hex.length && out.length < n; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  }
  return out;
}

// Ведомость отдельным листом — суммы числами, чтобы их можно было складывать формулами
function exportPayroll_(data, settings) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var name = 'Ведомость ' + data.from + ' — ' + data.to + (data.label ? ' — ' + data.label : '');
  var sh = ss.getSheetByName(name);
  if (sh) sh.clear(); else sh = ss.insertSheet(name);
  var names = { hour: 'В час', shift: 'За смену', month: 'Оклад' };
  var head = ['Сотрудник', 'Должность', 'Оплата', 'Ставка', 'Смен', 'Часов', 'Начислено', 'Премии', 'Штрафы', 'Авансы', 'Выплаты', 'К выплате (' + settings.currency + ')'];
  var rows = data.rows.map(function (r) {
    return [r.name, r.position || '', names[r.payType] || r.payType, r.rate, r.shifts, r.hours, r.base, r.bonus, r.fine, r.advance, r.payout, r.due];
  });
  var t = data.totals;
  rows.push(['Итого', '', '', '', t.shifts, t.hours, t.base, t.bonus, t.fine, t.advance, t.payout, t.due]);
  sh.getRange(1, 1, 1, head.length).setNumberFormat('@').setValues([head]).setFontWeight('bold').setBackground('#15171c').setFontColor('#ffffff');
  if (rows.length) {
    // Имя, должность и вид оплаты — текстом, иначе «=…» станет формулой, «2/2» — датой, «007» — числом
    sh.getRange(2, 1, rows.length, 3).setNumberFormat('@');
    sh.getRange(2, 1, rows.length, head.length).setValues(rows);
    sh.getRange(rows.length + 1, 1, 1, head.length).setFontWeight('bold').setBackground('#d4ff3a');
    // Ставка и часы бывают дробными, смены и деньги — целые (без висящего разделителя «45 000,»)
    sh.getRange(2, 4, rows.length, 1).setNumberFormat('#,##0.00');
    sh.getRange(2, 5, rows.length, 1).setNumberFormat('0');
    sh.getRange(2, 6, rows.length, 1).setNumberFormat('#,##0.00');
    sh.getRange(2, 7, rows.length, 6).setNumberFormat('#,##0');
  }
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, head.length);
  return { sheetName: name, url: ss.getUrl() + '#gid=' + sh.getSheetId() };
}

function smenaCore_() {
  return SmenaCore.createCore(sheetStore_(), {
    now: function () { return Date.now(); },
    randomBytes: randomBytes_,
    exportPayroll: exportPayroll_
  });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Веб-приложение: сайт присылает POST с JSON в теле (text/plain)
function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'Неверный запрос', code: 'bad' }); }
  return json_(smenaCore_().handle(req));
}

// Открыли ссылку в браузере — покажем, что сервер жив
function doGet() {
  return json_(smenaCore_().handle({ action: 'info' }));
}

function say_(message) {
  Logger.log(message);
  try { SpreadsheetApp.getUi().alert('Смена', message, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* запуск из редактора — смотрите журнал */ }
}

// Название компании из имени таблицы — только если таблицу назвали «Смена — …».
// «Новая таблица» или «Untitled spreadsheet» в название не попадают: остаётся значение по умолчанию
function businessNameFromTitle_(title) {
  var m = String(title || '').match(/^\s*Смена\s*[—–-]\s*(.+)$/);
  var name = m ? m[1].trim().slice(0, 60) : '';
  return name || SmenaCore.DEFAULTS.businessName;
}

// Снять блокировки входа после неверных попыток: коды работников, логин админа, чужие логины
function clearLoginLocks_(store) {
  ['fails_w', 'fails_a', 'fails_ax'].forEach(function (k) { store.setPrivate(k, '[]'); });
}

// Первый запуск: листы, настройки по умолчанию, пароль администратора
function setup() {
  var store = sheetStore_();
  Object.keys(SmenaCore.SCHEMA).forEach(function (t) { store.ensure(t); });
  clearLoginLocks_(store);
  var core = SmenaCore.createCore(store, { now: function () { return Date.now(); }, randomBytes: randomBytes_ });
  var have = {};
  store.all('settings').forEach(function (r) { have[r.id] = 1; });
  Object.keys(SmenaCore.DEFAULTS).forEach(function (k) {
    if (!have[k]) core.setSetting(k, k === 'businessName' ? businessNameFromTitle_(SpreadsheetApp.getActiveSpreadsheet().getName()) : SmenaCore.DEFAULTS[k]);
  });
  if (core.isReady()) {
    say_('Листы на месте, вход администратора уже настроен (логин: ' + core.adminLoginName() + '). Забыли пароль — запустите функцию resetPassword.');
    return;
  }
  var password = core.generatePassword();
  core.setAdminPassword(password);
  say_('Готово! Вход администратора — логин: ' + core.adminLoginName() + ', пароль: ' + password + '\n\nДальше: «Начать развертывание» → «Новое развертывание» → «Веб-приложение», запуск от имени «Я», доступ «Все». Ссылку вставьте на сайте «Смены», войдите и задайте свои логин и пароль в «Настройках» → «Вход администратора».');
}

// Новый пароль администратора (логин прежний, старые входы в админку сбросятся, блокировки входа снимутся)
function resetPassword() {
  var store = sheetStore_();
  var core = SmenaCore.createCore(store, { now: function () { return Date.now(); }, randomBytes: randomBytes_ });
  var password = core.generatePassword();
  core.setAdminPassword(password);
  clearLoginLocks_(store);
  say_('Вход администратора — логин: ' + core.adminLoginName() + ', новый пароль: ' + password);
}

function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('Смена')
      .addItem('Первый запуск (setup)', 'setup')
      .addItem('Новый пароль администратора', 'resetPassword')
      .addToUi();
  } catch (e) { /* без интерфейса */ }
}
