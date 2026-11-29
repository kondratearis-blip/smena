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
