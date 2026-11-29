/* «Смена» — период для «Графика» и «Зарплаты»: неделя, месяц, первая или вторая половина месяца, свои даты.
   Переключатель вида периода, стрелки «назад / вперёд», кнопка «Сегодня» и окно «Свои даты». */
var Period = (function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var MAX_DAYS = 62; // свои даты — не больше двух месяцев: шире сетка графика нечитаема
  var KINDS = ['week', 'month', 'h1', 'h2', 'custom'];

  function lastDay(month) { return U.monthBounds(month).to; }

  // Период вида kind, в который попадает дата
  function make(kind, date) {
    var month = date.slice(0, 7);
    if (kind === 'month') { var b = U.monthBounds(month); return { kind: 'month', from: b.from, to: b.to }; }
    if (kind === 'h1') return { kind: 'h1', from: month + '-01', to: month + '-15' };
    if (kind === 'h2') return { kind: 'h2', from: month + '-16', to: lastDay(month) };
    var mon = U.mondayOf(date);
    return { kind: 'week', from: mon, to: U.addDays(mon, 6) };
  }
  // Половина месяца, в которую попадает дата
  function half(date) { return make(+date.slice(8, 10) <= 15 ? 'h1' : 'h2', date); }
  function custom(from, to) { return { kind: 'custom', from: from, to: to }; }
  function length(p) { return U.diffDays(p.from, p.to) + 1; }
  function contains(p, date) { return date >= p.from && date <= p.to; }
  function same(a, b) { return !!a && !!b && a.from === b.from && a.to === b.to; }

  // Соседний период: неделя ±7 дней, месяц ±1, половины идут подряд (1–15 → 16–31 → 1–15 следующего месяца),
  // свои даты сдвигаются на свою длину
  function step(p, dir) {
    if (p.kind === 'week') return make('week', U.addDays(p.from, 7 * dir));
    if (p.kind === 'month') return make('month', dir < 0 ? U.addDays(p.from, -1) : U.addDays(p.to, 1));
    if (p.kind === 'h1' || p.kind === 'h2') return half(dir < 0 ? U.addDays(p.from, -1) : U.addDays(p.to, 1));
    var n = length(p);
    return custom(U.addDays(p.from, n * dir), U.addDays(p.to, n * dir));
  }
  // Сменили вид периода: опорная дата — сегодня, если оно в текущем периоде, иначе его первый день
  function switchKind(p, kind, today) {
    var anchor = contains(p, today) ? today : p.from;
    return make(kind, anchor);
  }
  // Период выплат из настроек: раз в месяц — месяц, два раза — половина с сегодняшним днём
  function payDefault(today, payPeriod) { return payPeriod === 'half' ? half(today) : make('month', today); }
  function valid(p) {
    return !!p && KINDS.indexOf(p.kind) >= 0 && U.isDate(p.from) && U.isDate(p.to) && p.from <= p.to && length(p) <= MAX_DAYS;
  }

  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function label(p) { return p.kind === 'month' ? cap(Ui.monthLabel(p.from.slice(0, 7))) : Ui.rangeLabel(p.from, p.to); }
  // «Текущая неделя», «Прошедший месяц», «Будущий период»
  function status(p, today) {
    var when = contains(p, today) ? 0 : (p.from > today ? 1 : -1);
    if (p.kind === 'week') return ['Прошедшая', 'Текущая', 'Будущая'][when + 1] + ' неделя';
    if (p.kind === 'month') return ['Прошедший', 'Текущий', 'Будущий'][when + 1] + ' месяц';
    return ['Прошедший', 'Текущий', 'Будущий'][when + 1] + ' период';
  }
  function kindName(kind, p) {
    if (kind === 'week') return 'Неделя';
    if (kind === 'month') return 'Месяц';
    if (kind === 'h1') return '1–15';
    if (kind === 'h2') return '16–' + (+lastDay((p.kind === 'custom' ? p.to : p.from).slice(0, 7)).slice(8));
    return 'Даты';
  }
  var KIND_ARIA = { week: 'Неделя', month: 'Месяц', h1: 'Первая половина месяца', h2: 'Вторая половина месяца', custom: 'Свои даты' };

  // Разметка переключателя. opts: { today, noFuture — стрелка «вперёд» выключена, когда период дошёл до сегодня }
  function toolbar(p, opts) {
    var today = opts.today;
    var nextOff = opts.noFuture && p.to >= today;
    return '<div class="seg period-kinds" role="group" aria-label="Вид периода">' +
      KINDS.map(function (k) {
        return '<button type="button" data-pkind="' + k + '" aria-pressed="' + (p.kind === k) + '" aria-label="' + esc(KIND_ARIA[k]) + '">' +
          (k === 'custom' ? icon('calendar', 'ico--xs') + ' ' : '') + esc(kindName(k, p)) + '</button>';
      }).join('') + '</div>' +
      '<div class="week-nav"><button class="btn btn--icon" type="button" data-pnav="-1" aria-label="Предыдущий период">' + icon('left') + '</button>' +
      '<b>' + esc(label(p)) + '</b>' +
      '<button class="btn btn--icon" type="button" data-pnav="1" aria-label="Следующий период"' + (nextOff ? ' disabled' : '') + '>' + icon('right') + '</button></div>' +
      (contains(p, today) ? '' : '<button class="btn btn--sm" type="button" data-pnav="0">Сегодня</button>');
  }

  // Обработчики переключателя. get() — текущий период, onChange(p) — выбран новый период
  function bind(scope, opts) {
    $$('[data-pnav]', scope).forEach(function (b) {
      b.addEventListener('click', function () {
        var v = +b.getAttribute('data-pnav'), p = opts.get();
        if (v === 0) opts.onChange(p.kind === 'custom' ? custom(opts.today, U.addDays(opts.today, length(p) - 1)) : (p.kind === 'h1' || p.kind === 'h2' ? half(opts.today) : make(p.kind, opts.today)));
        else opts.onChange(step(p, v));
      });
    });
    $$('[data-pkind]', scope).forEach(function (b) {
      b.addEventListener('click', function () {
        var kind = b.getAttribute('data-pkind'), p = opts.get();
        if (kind === 'custom') { pickDates(p, opts.onChange); return; }
        if (kind === p.kind) return;
        opts.onChange(switchKind(p, kind, opts.today));
      });
    });
  }

  // Окно «Свои даты»: с какого по какое число, до 62 дней
  function pickDates(p, onChange) {
    var m = Ui.modal({
      title: 'Свои даты',
      sub: 'Любой отрезок до ' + MAX_DAYS + ' дней, можно захватить два месяца.',
      body: '<form id="periodForm" style="display:grid;gap:14px" novalidate><div class="grid2">' +
        '<label class="field"><span>С</span><input class="input" type="date" name="from" value="' + esc(p.from) + '" required></label>' +
        '<label class="field"><span>По</span><input class="input" type="date" name="to" value="' + esc(p.to) + '" required></label></div>' +
        '<p class="muted" id="periodLen" style="font-size:13px;margin-top:-6px"></p>' +
        '<p class="login__error" id="periodErr" role="alert" style="text-align:left"></p></form>',
      foot: '<span class="spacer"></span><button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="periodForm">Показать</button>'
    });
    var form = $('#periodForm', m.el), err = $('#periodErr', m.el);
    var check = function () {
      var from = form.from.value, to = form.to.value;
      if (!U.isDate(from) || !U.isDate(to)) return 'Укажите обе даты';
      if (from > to) return 'Дата «С» позже даты «По»';
      if (U.diffDays(from, to) + 1 > MAX_DAYS) return 'Не больше ' + MAX_DAYS + ' дней';
      return '';
    };
    var info = function () {
      var bad = check(), n = bad ? 0 : U.diffDays(form.from.value, form.to.value) + 1;
      $('#periodLen', m.el).textContent = n ? n + ' ' + Ui.plural(n, 'день', 'дня', 'дней') : '';
      err.textContent = '';
    };
    info();
    form.addEventListener('input', info);
    form.addEventListener('change', info);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var bad = check();
      if (bad) { err.textContent = bad; return; }
      m.close();
      onChange(custom(form.from.value, form.to.value));
    });
    setTimeout(function () { try { form.from.focus(); } catch (x) { /* окно уже закрыли */ } }, 60);
  }

  // Память выбора между заходами (только вид периода и свои даты, данные — на сервере как раньше)
  function load(key, today, fallback) {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { saved = null; }
    if (saved && saved.kind === 'custom' && valid(saved)) return custom(saved.from, saved.to);
    if (saved && (saved.kind === 'h1' || saved.kind === 'h2')) return half(today);
    if (saved && (saved.kind === 'week' || saved.kind === 'month')) return make(saved.kind, today);
    return fallback;
  }
  function save(key, p) {
    try { localStorage.setItem(key, JSON.stringify({ kind: p.kind, from: p.from, to: p.to })); } catch (e) { /* приватный режим */ }
  }

  return {
    MAX_DAYS: MAX_DAYS, make: make, half: half, custom: custom, step: step, switchKind: switchKind, payDefault: payDefault,
    length: length, contains: contains, same: same, valid: valid, label: label, status: status,
    toolbar: toolbar, bind: bind, pickDates: pickDates, load: load, save: save
  };
})();
