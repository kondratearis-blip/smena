/* «Смена» — график: таблица сотрудники × дни за выбранный период (неделя, месяц, половина месяца, свои даты),
   кисть шаблонов, редактор смены с выбором дней месяца, копирование недели, часы и начисление по графику. */
(function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var PERIOD_KEY = 'smena.schedPeriod';
  var el, state, period = null, shifts = [], brush = null, painting = null, loading = false;
  var seq = 0; // номер последнего запроса периода: ответы на устаревшие запросы отбрасываем
  var brushSig = ''; // какой именно шаблон выбран кистью: индекс сдвигается, если шаблоны правили в настройках

  function render(container, st) {
    el = container; state = st;
    period = period || Period.load(PERIOD_KEY, state.today, Period.make('week', state.today));
    el.innerHTML = Admin.head('График', '', '') + '<div id="schedBrush"></div><div id="schedBody"><div class="loading"><span class="spinner"></span></div></div>';
    load();
  }
  function leave() { painting = null; seq++; clearTimeout(redrawTimer); }
  // Экран графика ещё открыт: контейнер в документе, активен «График» и его разметка на месте
  function alive() { return !!el && state.view === 'schedule' && document.documentElement.contains(el) && !!$('#schedBody', el); }

  function days() { return U.eachDay(period.from, period.to); }
  // Больше недели — компактная сетка: узкие клетки, короткое время смен
  function compact() { return Period.length(period) > 7; }
  function templates() { return state.settings.templatesList || []; }

  function load() {
    if (!alive()) return;
    var my = ++seq;
    loading = true;
    clearTimeout(redrawTimer); // таблицу всё равно перерисует ответ
    drawHead();
    Api.call('range', { from: period.from, to: period.to }).then(function (d) {
      // Пока шёл запрос, перелистнули период или ушли с экрана — этот ответ уже не нужен
      if (my !== seq || !alive()) return;
      shifts = d.shifts;
      d.staff.forEach(function (s) { Admin.upsert(state.staff, s); });
      loading = false;
      drawBrush();
      drawTable(true);
    }).catch(function (e) {
      if (my !== seq || !alive()) return;
      loading = false; Ui.error(e);
    });
  }
  function setPeriod(p) {
    period = p;
    Period.save(PERIOD_KEY, p);
    load();
  }

  var FOCUS_ATTRS = ['data-pnav', 'data-pkind', 'data-copy-week', 'data-print', 'data-team-filter'];
  function drawHead() {
    var headEl = $('.page-head', el);
    var isWeek = period.kind === 'week';
    // Шапка перерисовывается целиком: запомним, на какой кнопке был фокус, чтобы вернуть его на такую же
    var a = document.activeElement, focusAttr = null;
    if (a && a !== headEl && headEl.contains(a)) {
      FOCUS_ATTRS.some(function (k) {
        if (!a.hasAttribute(k)) return false;
        focusAttr = '[' + k + (a.getAttribute(k) ? '="' + a.getAttribute(k) + '"' : '') + ']';
        return true;
      });
    }
    // Выбранная команда — в подзаголовке: видно на экране и на печати
    var sub = Period.status(period, state.today) + (isWeek ? '' : ' · ' + esc(Ui.rangeLabel(period.from, period.to)));
    if (Admin.teamFilterName()) sub += ' · команда «' + esc(Admin.teamFilterName()) + '»';
    headEl.outerHTML = Admin.head('График', sub,
      Period.toolbar(period, { today: state.today }) +
      Admin.teamSelect() +
      // Копирование — недельное действие сервера, поэтому кнопка только в виде «Неделя»
      (isWeek ? '<button class="btn btn--sm" type="button" data-copy-week>' + icon('copy') + 'Как на прошлой неделе</button>' : '') +
      '<button class="btn btn--sm btn--ghost" type="button" data-print>' + icon('print') + '<span class="sr-only">Печать</span></button>');
    bindHead();
    if (focusAttr) {
      // «Сегодня» в текущем периоде пропадает — тогда фокус на первую доступную кнопку шапки
      var newHead = $('.page-head', el);
      var target = $(focusAttr, newHead) || $('.toolbar button:not([disabled])', newHead);
      if (target) target.focus();
    }
  }
  function bindHead() {
    var headEl = $('.page-head', el);
    Period.bind(headEl, { today: state.today, get: function () { return period; }, onChange: setPeriod });
    var cw = $('[data-copy-week]', el);
    if (cw) cw.addEventListener('click', copyWeek);
    $('[data-print]', el).addEventListener('click', function () { window.print(); });
    Admin.bindTeamSelect(headEl, function () { drawHead(); if (!loading) drawTable(true); });
  }

  function drawBrush() {
    var box = $('#schedBrush', el);
    if (!box) return;
    var tpl = templates();
    // Шаблоны могли поменять в настройках: находим выбранный шаблон заново, а если его удалили — снимаем кисть
    if (brush !== null && brush !== 'eraser') {
      var found = tpl.map(tplSig).indexOf(brushSig);
      brush = found >= 0 ? found : null;
    }
    box.innerHTML = '<div class="brushbar no-print" role="toolbar" aria-label="Кисть"><span class="brushbar__label">' + icon('brush') + 'Кисть</span>' +
      tpl.map(function (t, i) { return '<button class="brush" type="button" data-brush="' + i + '" aria-pressed="' + (brush === i) + '">' + esc(t.name) + ' <small>' + esc(t.start + '–' + t.end) + '</small></button>'; }).join('') +
      '<button class="brush brush--eraser" type="button" data-brush="eraser" aria-pressed="' + (brush === 'eraser') + '">' + icon('eraser') + 'Ластик</button>' +
      '<span class="hint" id="brushHint" style="margin-left:auto">' + esc(hintText()) + '</span></div>';
    $$('[data-brush]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-brush');
        v = v === 'eraser' ? 'eraser' : +v;
        brush = brush === v ? null : v;
        brushSig = typeof brush === 'number' ? tplSig(templates()[brush]) : '';
        $$('[data-brush]', box).forEach(function (x) { var xv = x.getAttribute('data-brush'); x.setAttribute('aria-pressed', String((xv === 'eraser' ? 'eraser' : +xv) === brush)); });
        $('#brushHint', el).textContent = hintText();
        var t = $('.sched', el);
        if (t) t.classList.toggle('is-brush', brush !== null);
      });
    });
  }
  function tplSig(t) { return t ? t.name + '|' + t.start + '|' + t.end : ''; }
  // Текст подсказки — обычная строка: в разметку вставляем только через esc(), в textContent — как есть
  function hintText() {
    var t = brush === null || brush === 'eraser' ? null : templates()[brush];
    if (brush === 'eraser') return 'Ластик: проведите по клеткам или нажмите Enter на клетке, чтобы убрать смены.';
    if (!t) return 'Выберите шаблон и проведите по клеткам. Без кисти — клик или Enter по клетке открывает смену.';
    return 'Кисть «' + t.name + '»: клик, Enter или протяжка по клеткам. Повторный клик убирает смену.';
  }
  // Подпись клетки для экранного диктора: сотрудник, день и смены в нём
  function cellLabel(person, date, list) {
    return (person ? person.name : 'Сотрудник') + ', ' + Ui.dow(date) + ', ' + Ui.dayMon(date) + ': ' +
      (list.length ? list.map(function (x) { return x.start + '–' + x.end; }).join(', ') : 'смен нет');
  }

  function cellShifts(staffId, date) {
    return shifts.filter(function (s) { return s.staffId === staffId && s.date === date; }).sort(function (a, b) { return a.start < b.start ? -1 : 1; });
  }
  // Короткое время для узкой клетки: «09:00» → «9», «09:30» → «9:30»
  function shortTime(t) { var h = +t.slice(0, 2), m = t.slice(3, 5); return h + (m === '00' ? '' : ':' + m); }
  function chip(s, staff) {
    var br = U.num(s.breakMin);
    var time = compact() ? shortTime(s.start) + '–' + shortTime(s.end) : s.start + '–' + s.end;
    return '<button class="chip' + (s._pending ? ' is-pending' : '') + '" type="button" data-shift="' + esc(s.id) + '" style="--c:' + esc(staff.color) + '" title="' + esc(s.start + '–' + s.end + ' · ' + (s.note ? s.note + ' · ' : '') + 'перерыв ' + (br ? br + ' мин' : 'нет')) + '"><span>' + esc(time) + '</span>' + (s.note ? '<small>' + icon('edit', 'ico--xs') + '</small>' : '') + '</button>';
  }

  // Начисление по графику за период — тем же расчётом, что и ведомость, но часы и смены берутся из графика
  // (все дни периода считаются наступившими). Премий, штрафов и выплат здесь нет
  var FAR_FUTURE = Date.UTC(2100, 0, 1);
  function planPay(s) {
    var st = Object.assign({}, state.settings, { hoursSource: 'plan' });
    return SmenaCore.payrollRow(s, period.from, period.to, shifts, [], [], st, FAR_FUTURE).base;
  }
  function totalTitle() {
    if (period.kind === 'week') return 'За неделю';
    if (period.kind === 'month') return 'За месяц';
    return 'За период';
  }

  // focusFrom — элемент таблицы, на который вернуть фокус после перерисовки (например, клетка, из которой открыли редактор)
  function drawTable(animate, focusFrom) {
    var body = $('#schedBody', el);
    if (!body) return;
    // Клетка или смена с фокусом пропадёт при перерисовке — запомним её, чтобы вернуть фокус на такую же
    var a = focusFrom && body.contains(focusFrom) ? focusFrom : document.activeElement;
    var focusCell = a && a !== body && body.contains(a) && a.closest ? a.closest('td.cell') : null;
    var focusChip = focusCell && a.closest('[data-shift]');
    // Мышью клетка тоже получает фокус: прокручиваем к ней только при клавиатурном фокусе, иначе отложенная
    // перерисовка после мазка кистью дёргала бы страницу назад, если её уже пролистали
    var focusKey = focusCell ? { staff: focusCell.getAttribute('data-staff'), date: focusCell.getAttribute('data-date'), shift: focusChip ? focusChip.getAttribute('data-shift') : '', scroll: a === focusFrom || keyboardFocus(a) } : null;
    // Тихая перерисовка (после правки) не сбрасывает прокрутку широкой сетки
    var oldSheet = $('.sheet', body), keepScroll = oldSheet && !animate ? { left: oldSheet.scrollLeft, top: oldSheet.scrollTop } : null;
    var staff = Admin.activeStaff();
    if (!staff.length) {
      body.innerHTML = '<div class="card"><div class="empty"><b>Сначала добавьте сотрудников</b><a class="btn btn--primary" style="margin-top:12px" href="#/staff" data-nav="staff">' + icon('plus') + 'Сотрудники</a></div></div>';
      return;
    }
    staff = staff.filter(Admin.inTeam);
    if (!staff.length) {
      body.innerHTML = '<div class="card"><div class="empty"><b>В команде «' + esc(Admin.teamFilterName()) + '» пока никого</b>Выберите другую команду или добавьте людей в разделе «Сотрудники».</div></div>';
      return;
    }
    // Есть команды и выбраны «Все» — строки идут группами по командам с заголовком группы
    var groups = Admin.teams().length && !Admin.teamFilter() ? Admin.groupByTeam(staff) : [{ team: false, staff: staff }];
    var ds = days(), tzv = Admin.tz(), small = compact(), cur = Admin.cur();
    var weekend = function (d) { return U.dayIndex(d) > 4; };
    var html = '<div class="sheet"><table class="grid-table sched' + (small ? ' sched--compact' : '') + (brush !== null ? ' is-brush' : '') + '"><thead><tr><th class="col-name" scope="col">Сотрудник</th>' +
      ds.map(function (d, i) {
        var cls = (d === state.today ? 'is-today ' : '') + (weekend(d) ? 'is-weekend' : '');
        var mon = esc(Ui.dayMon(d).split(' ')[1] || '');
        // В узкой сетке месяц подписываем только у первого столбца и у 1-го числа
        var dayB = small ? (+d.slice(8)) + (i === 0 || d.slice(8) === '01' ? ' <small>' + mon + '</small>' : '') : (+d.slice(8)) + ' ' + mon;
        return '<th scope="col" class="' + cls + '"><div class="dayhead"><span>' + esc(Ui.dow(d)) + '</span><b>' + dayB + '</b></div></th>';
      }).join('') + '<th class="col-total" scope="col">' + totalTitle() + '</th></tr></thead>';
    var dayTotals = ds.map(function () { return { people: 0, hours: 0 }; });
    var allPay = 0;
    groups.forEach(function (g) {
    html += '<tbody>';
    if (g.team !== false) {
      // Подпись в span со sticky: при прокрутке широкой таблицы вбок название группы остаётся на виду
      html += '<tr class="sched-group"><th colspan="' + (ds.length + 2) + '" scope="rowgroup"><span class="sched-group__label">' +
        (g.team ? '<i class="team-dot" style="--c:' + esc(g.team.color) + '" aria-hidden="true"></i>' + esc(g.team.name) : 'Без команды') +
        ' <small>' + g.staff.length + ' чел</small></span></th></tr>';
    }
    g.staff.forEach(function (s) {
      var sumHours = 0, sumShifts = 0;
      html += '<tr><th class="col-name" scope="row">' + Admin.who(s) + '</th>';
      ds.forEach(function (d, i) {
        var list = cellShifts(s.id, d);
        if (list.length) { dayTotals[i].people++; }
        list.forEach(function (x) { var h = U.shiftHours(x, tzv); sumHours += h; sumShifts++; dayTotals[i].hours += h; });
        var cls = (d === state.today ? 'is-today ' : '') + (weekend(d) ? 'is-weekend' : '');
        html += '<td class="cell ' + cls + '" data-staff="' + esc(s.id) + '" data-date="' + d + '" tabindex="0" aria-label="' + esc(cellLabel(s, d, list)) + '" aria-describedby="brushHint"><div class="cell__stack">' + list.map(function (x) { return chip(x, s); }).join('') + '</div><span class="cell__add" aria-hidden="true">' + icon('plus') + '</span></td>';
      });
      var pay = U.num(s.rate) > 0 ? planPay(s) : 0;
      allPay += pay;
      html += '<td class="col-total"><b>' + Ui.numRu(sumHours, 1) + ' ч</b><div class="muted" style="font-size:12px">' + sumShifts + ' ' + Ui.plural(sumShifts, 'смена', 'смены', 'смен') + '</div>' +
        (pay ? '<div class="plan-pay" title="Начисление по графику">' + Ui.money(pay, cur) + '</div>' : '') + '</td></tr>';
    });
    html += '</tbody>';
    });
    var allHours = dayTotals.reduce(function (a, b) { return a + b.hours; }, 0);
    html += '<tfoot><tr><td class="col-name">Итого по дням</td>' + dayTotals.map(function (t) {
      return small ? '<td>' + t.people + ' чел<br>' + Ui.numRu(t.hours, 1) + ' ч</td>' : '<td>' + t.people + ' чел · ' + Ui.numRu(t.hours, 1) + ' ч</td>';
    }).join('') + '<td class="col-total"><b>' + Ui.numRu(allHours, 1) + ' ч</b>' + (allPay ? '<div class="plan-pay">' + Ui.money(allPay, cur) + '</div>' : '') + '</td></tr></tfoot></table></div>' +
      '<div class="sched-note"><p class="muted">Сумма в итогах — начисление по графику за ' + esc(Ui.rangeLabel(period.from, period.to)) + ': почасовым — по часам смен, посменным — по дням со сменой, окладу — за дни периода. Без премий и штрафов. Фактическая зарплата — по отметкам, в ведомости.</p>' +
      '<button class="btn btn--sm no-print" type="button" data-pay-link>' + icon('wallet') + 'Ведомость за эти дни</button></div>';
    body.innerHTML = html;
    bindTable();
    var sheet = $('.sheet', body);
    if (keepScroll) { sheet.scrollLeft = keepScroll.left; sheet.scrollTop = keepScroll.top; }
    else if (small) {
      // Длинный период: сразу показываем сегодняшний столбец (перед ним — пара прошедших дней)
      var th = $('thead th.is-today', body), nameTh = $('thead .col-name', body);
      if (th && nameTh) sheet.scrollLeft = Math.max(0, th.offsetLeft - nameTh.offsetWidth - th.offsetWidth * 2);
    }
    if (focusKey) {
      var back = (focusKey.shift && $('[data-shift="' + focusKey.shift + '"]', body)) || $('td.cell[data-staff="' + focusKey.staff + '"][data-date="' + focusKey.date + '"]', body);
      if (back) back.focus({ preventScroll: !focusKey.scroll });
    }
    if (animate) Ui.animIn($$('.sched tbody tr', body), { y: 10, stagger: .035, duration: .5 });
  }

  // «Ведомость за эти дни»: «Зарплата» откроется на том же периоде
  function openPayroll() {
    Admin.state.payrollPeriod = { kind: period.kind, from: period.from, to: period.to };
    Admin.go('payroll');
  }

  // Фокус пришёл с клавиатуры (:focus-visible). Старые браузеры без этого селектора — считаем, что да
  function keyboardFocus(x) { try { return x.matches(':focus-visible'); } catch (e) { return true; } }

  /* ---------- Клики и кисть ---------- */
  function bindTable() {
    var link = $('[data-pay-link]', el);
    if (link) link.addEventListener('click', openPayroll);
    var table = $('.sched', el);
    table.addEventListener('click', function (e) {
      if (brush !== null) return;
      var c = e.target.closest('[data-shift]');
      if (c) { var s = shifts.filter(function (x) { return x.id === c.getAttribute('data-shift'); })[0]; if (s && !s._pending) editor(s); return; }
      var td = e.target.closest('td.cell');
      if (td) editor(null, { staffId: td.getAttribute('data-staff'), date: td.getAttribute('data-date') });
    });
    // Клавиатура: Enter или пробел на клетке — как клик (без кисти открывает редактор, с кистью — мазок по одной клетке)
    table.addEventListener('keydown', function (e) {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat || painting || !e.target.matches('td.cell')) return;
      e.preventDefault();
      var td = e.target;
      if (brush === null) { editor(null, { staffId: td.getAttribute('data-staff'), date: td.getAttribute('data-date') }); return; }
      var mode = brushMode(td);
      if (!mode) return;
      painting = { mode: mode, seen: {} };
      applyBrush(td);
      painting = null;
    });
    table.addEventListener('pointerdown', function (e) {
      if (brush === null || e.button > 0) return;
      var td = e.target.closest('td.cell');
      if (!td) return;
      e.preventDefault();
      var mode = brushMode(td);
      if (!mode) return;
      painting = { mode: mode, seen: {} };
      applyBrush(td);
      var move = function (ev) {
        if (!painting) return;
        var target = document.elementFromPoint(ev.clientX, ev.clientY);
        var cell = target && target.closest ? target.closest('td.cell') : null;
        if (cell && table.contains(cell)) applyBrush(cell);
      };
      var up = function () { painting = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }

  // Режим мазка с первой клетки: стереть всё, убрать такую же смену или добавить. null — шаблона кисти больше нет
  function brushMode(td) {
    if (brush === 'eraser') return 'erase';
    var t = templates()[brush];
    if (!t) {
      // Шаблон удалили в настройках, пока кисть была выбрана: снимаем кисть
      brush = null;
      drawBrush();
      var table = $('.sched', el);
      if (table) table.classList.remove('is-brush');
      return null;
    }
    var list = cellShifts(td.getAttribute('data-staff'), td.getAttribute('data-date'));
    return list.some(function (s) { return s.start === t.start && s.end === t.end; }) ? 'remove' : 'add';
  }

  function applyBrush(td) {
    var staffId = td.getAttribute('data-staff'), date = td.getAttribute('data-date');
    var key = staffId + '|' + date;
    if (painting.seen[key]) return;
    painting.seen[key] = 1;
    var list = cellShifts(staffId, date);
    if (painting.mode === 'erase') { list.forEach(removeShift); return; }
    var t = templates()[brush];
    if (!t) return;
    var same = list.filter(function (s) { return s.start === t.start && s.end === t.end; });
    if (painting.mode === 'remove') { same.forEach(removeShift); return; }
    if (same.length) return;
    // Ошибку addShift уже показал тостом — здесь только гасим, чтобы не было «Uncaught (in promise)»
    var saving = addShift({ staffId: staffId, date: date, start: t.start, end: t.end, breakMin: t.breakMin, note: '' });
    if (saving && saving.catch) saving.catch(function () {});
  }

  function refreshCell(staffId, date) {
    var td = $('td.cell[data-staff="' + staffId + '"][data-date="' + date + '"]', el);
    if (!td) return;
    var s = Admin.staffById(staffId);
    var list = cellShifts(staffId, date);
    td.querySelector('.cell__stack').innerHTML = list.map(function (x) { return chip(x, s); }).join('');
    td.setAttribute('aria-label', cellLabel(s, date, list));
  }
  var redrawTimer = null;
  function scheduleRedraw() {
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(function () {
      if (!alive() || loading) return; // с экрана ушли или грузится другая неделя — её ответ сам перерисует таблицу
      if (!painting) drawTable(false); else scheduleRedraw();
    }, 700);
  }

  function addShift(input) {
    var temp = Object.assign({ id: 'tmp' + Math.random().toString(36).slice(2), _pending: true }, input, { breakMin: String(input.breakMin) });
    shifts.push(temp);
    refreshCell(input.staffId, input.date);
    Ui.pop($('[data-shift="' + temp.id + '"]', el));
    return Api.call('saveShift', { shift: input }).then(function (d) {
      shifts = shifts.filter(function (x) { return x.id !== temp.id; });
      if (temp._cancel) {
        // Пока смена сохранялась, её убрали повторным кликом или ластиком — удаляем и на сервере.
        // Свежая загрузка недели могла уже принести эту смену — в графике её тоже не показываем
        shifts = shifts.filter(function (x) { return x.id !== d.shift.id; });
        refreshCell(input.staffId, input.date);
        return Api.call('deleteShift', { id: d.shift.id }).then(function () {
          scheduleRedraw();
          return null;
        }, function (e) {
          Admin.upsert(shifts, d.shift);
          refreshCell(input.staffId, input.date);
          Ui.error(e);
          return d.shift;
        });
      }
      // upsert, а не push: свежая загрузка недели могла уже принести эту смену
      Admin.upsert(shifts, d.shift);
      refreshCell(input.staffId, input.date);
      scheduleRedraw();
      return d.shift;
    }).catch(function (e) {
      shifts = shifts.filter(function (x) { return x.id !== temp.id; });
      refreshCell(input.staffId, input.date);
      if (!temp._cancel) Ui.error(e); // отменённую смену не сохранили — так и нужно, ошибку не показываем
      throw e;
    });
  }
  function removeShift(s) {
    if (s._pending) {
      // Смена ещё сохраняется: прячем её сразу, а на сервере удалим, когда придёт ответ (см. addShift)
      s._cancel = true;
      shifts = shifts.filter(function (x) { return x !== s; });
      refreshCell(s.staffId, s.date);
      return Promise.resolve();
    }
    shifts = shifts.filter(function (x) { return x.id !== s.id; });
    refreshCell(s.staffId, s.date);
    return Api.call('deleteShift', { id: s.id }).then(scheduleRedraw).catch(function (e) {
      shifts.push(s);
      refreshCell(s.staffId, s.date);
      Ui.error(e);
    });
  }

  /* ---------- Выбор дней месяца в новой смене ---------- */
  // Календарь месяца, в котором открыта клетка: отдельные дни кликом, диапазон «с … по …», быстрые кнопки
  function dayPicker(date) {
    var b = U.monthBounds(date.slice(0, 7)), first = U.mondayOf(b.from), gap = U.diffDays(first, b.from);
    var cal = '';
    for (var i = 0; i < 7; i++) cal += '<span class="mcal__dow' + (i > 4 ? ' is-weekend' : '') + '" aria-hidden="true">' + esc(Ui.dow(U.addDays(first, i))) + '</span>';
    for (i = 0; i < gap; i++) cal += '<span aria-hidden="true"></span>';
    U.eachDay(b.from, b.to).forEach(function (d) {
      cal += '<button type="button" class="mcal__day' + (U.dayIndex(d) > 4 ? ' is-weekend' : '') + (d === state.today ? ' is-today' : '') + '" data-day="' + d + '" aria-pressed="' + (d === date) + '" aria-label="' + esc(Ui.dayMon(d) + ', ' + Ui.dow(d)) + '">' + (+d.slice(8)) + '<i class="mcal__dot" aria-hidden="true"></i></button>';
    });
    return '<fieldset class="mpick" id="repeatDays"><legend class="mpick__title">Дни · ' + esc(Period.label(Period.make('month', date))) + '</legend>' +
      '<div class="seg mpick__quick" role="group" aria-label="Быстрый выбор дней">' +
        '<button type="button" data-quick="all">Весь месяц</button><button type="button" data-quick="work">Будни</button><button type="button" data-quick="off">Выходные</button><button type="button" data-quick="none">Снять</button></div>' +
      '<div class="mpick__range"><label class="field"><span>С</span><input class="input" type="date" name="rfrom" value="' + date + '" min="' + b.from + '" max="' + b.to + '"></label>' +
        '<label class="field"><span>По</span><input class="input" type="date" name="rto" value="' + b.to + '" min="' + b.from + '" max="' + b.to + '"></label>' +
        '<button class="btn btn--sm" type="button" data-range>Отметить</button></div>' +
      '<div class="mcal" role="group" aria-label="Дни месяца">' + cal + '</div>' +
      '<p class="muted mpick__info" id="repeatInfo" aria-live="polite"></p></fieldset>';
  }

  // Запуск задач не больше limit одновременно: месяц смен не уходит на сервер разом тридцатью запросами
  function eachLimited(items, limit, fn) {
    var next = 0, results = [];
    var worker = function () {
      if (next >= items.length) return Promise.resolve();
      var k = next++;
      return fn(items[k]).then(function (r) { results[k] = r; return worker(); });
    };
    var pool = [];
    for (var i = 0; i < Math.min(limit, items.length); i++) pool.push(worker());
    return Promise.all(pool).then(function () { return results; });
  }

  /* ---------- Редактор смены ---------- */
  function editor(shift, preset) {
    var isNew = !shift;
    var tpl = templates();
    var s = shift || { staffId: preset.staffId, date: preset.date, start: tpl[0] ? tpl[0].start : '09:00', end: tpl[0] ? tpl[0].end : '18:00', breakMin: tpl[0] ? tpl[0].breakMin : 60, note: '' };
    var person = Admin.staffById(s.staffId);
    // Открыли из таблицы (клетка или смена) — после сохранения вернём фокус на такую же в перерисованной таблице.
    // Элемент ищем заново: пока окно открыто, таблица могла перерисоваться
    var opener = document.activeElement;
    var fromTable = !!(opener && opener.closest && opener.closest('.sched'));
    var focusBack = function () {
      if (!fromTable) return null;
      return (!isNew && $('[data-shift="' + s.id + '"]', el)) || $('td.cell[data-staff="' + s.staffId + '"][data-date="' + s.date + '"]', el);
    };
    var m = Ui.modal({
      title: isNew ? 'Новая смена' : 'Смена',
      sub: esc(person ? person.name : '') + ' · ' + esc(Ui.fullDate(s.date)),
      body: '<form id="shiftForm" style="display:grid;gap:14px" novalidate>' +
        (tpl.length ? '<div class="field"><span>Шаблон</span><div class="row" style="gap:6px">' + tpl.map(function (t, i) { return '<button class="brush" type="button" data-tpl="' + i + '">' + esc(t.name) + ' <small>' + esc(t.start + '–' + t.end) + '</small></button>'; }).join('') + '</div></div>' : '') +
        '<div class="grid3"><label class="field"><span>Начало</span><input class="input" type="time" name="start" value="' + esc(s.start) + '" required></label>' +
        '<label class="field"><span>Конец</span><input class="input" type="time" name="end" value="' + esc(s.end) + '" required></label>' +
        '<label class="field"><span>Перерыв</span><select class="input select" name="breakMin">' + [0, 15, 30, 45, 60, 90, 120].map(function (v) { return '<option value="' + v + '"' + (v === U.num(s.breakMin) ? ' selected' : '') + '>' + (v ? v + ' мин' : 'нет') + '</option>'; }).join('') + '</select></label></div>' +
        '<p class="muted" id="shiftLen" style="font-size:13px;margin-top:-6px"></p>' +
        (isNew ? dayPicker(s.date) : '') +
        '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="200" value="' + esc(s.note || '') + '" placeholder="Например: подмена за Нурлана"></label>' +
        '<p class="login__error" id="shiftErr" role="alert" style="text-align:left"></p></form>',
      foot: (isNew ? '' : '<button class="btn btn--danger" type="button" data-del>' + icon('trash') + 'Удалить</button>') + '<span class="spacer"></span><button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="shiftForm" id="shiftSave">Сохранить</button>'
    });
    var form = m.el.querySelector('#shiftForm');
    var updateLen = function () {
      var x = { date: s.date, start: form.start.value, end: form.end.value, breakMin: form.breakMin.value };
      if (!U.isTime(x.start) || !U.isTime(x.end)) { m.el.querySelector('#shiftLen').textContent = ''; return; }
      var h = U.shiftHours(x, Admin.tz());
      m.el.querySelector('#shiftLen').textContent = 'Рабочих часов: ' + Ui.numRu(h, 2) + (x.end <= x.start ? ' · заканчивается на следующий день' : '');
    };
    updateLen();
    form.addEventListener('input', updateLen);
    form.addEventListener('change', updateLen);
    $$('[data-tpl]', m.el).forEach(function (b) {
      b.addEventListener('click', function () {
        var t = tpl[+b.getAttribute('data-tpl')];
        form.start.value = t.start; form.end.value = t.end; form.breakMin.value = String(t.breakMin);
        updateLen();
      });
    });
    var rep = m.el.querySelector('#repeatDays'), saveBtn = m.el.querySelector('#shiftSave');
    // Смены этого сотрудника в месяце календаря: по ним точки «уже есть смена» и пропуск дублей при сохранении.
    // Месяц шире загруженного периода (например, открыта неделя) — догружаем его одним запросом
    var monthB = U.monthBounds(s.date.slice(0, 7)), extra = [];
    var known = function (d) {
      var seen = {}, out = [];
      shifts.concat(extra).forEach(function (x) { if (x.staffId === s.staffId && x.date === d && !x._pending && !seen[x.id]) { seen[x.id] = 1; out.push(x); } });
      return out;
    };
    var pickedDays = function () { return rep ? $$('[data-day][aria-pressed="true"]', rep).map(function (b) { return b.getAttribute('data-day'); }) : [s.date]; };
    var syncPicker = function () {
      if (!rep) return;
      $$('[data-day]', rep).forEach(function (b) {
        var has = known(b.getAttribute('data-day')).length > 0;
        b.classList.toggle('has-shift', has);
        b.setAttribute('aria-label', Ui.dayMon(b.getAttribute('data-day')) + ', ' + Ui.dow(b.getAttribute('data-day')) + (has ? ', уже есть смена' : ''));
      });
      var n = pickedDays().length;
      $('#repeatInfo', m.el).textContent = (n ? 'Выбрано: ' + n + ' ' + Ui.plural(n, 'день', 'дня', 'дней') : 'Дни не выбраны') + '. Точка — у сотрудника уже есть смена в этот день.';
      saveBtn.textContent = n > 1 ? 'Добавить ' + n + ' ' + Ui.plural(n, 'смену', 'смены', 'смен') : 'Сохранить';
    };
    var ready = Promise.resolve();
    if (rep) {
      if (monthB.from < period.from || monthB.to > period.to) {
        ready = Api.call('range', { from: monthB.from, to: monthB.to }).then(function (d) {
          extra = d.shifts.filter(function (x) { return x.staffId === s.staffId; });
          if (m.el.isConnected) syncPicker();
        }, function () { /* не догрузилось — дубли отсеем по тому, что уже видно */ });
      }
      var setDays = function (test) { $$('[data-day]', rep).forEach(function (b) { b.setAttribute('aria-pressed', String(!!test(b.getAttribute('data-day'), b.getAttribute('aria-pressed') === 'true'))); }); };
      var applyRange = function () {
        var a = form.rfrom.value, z = form.rto.value;
        if (!U.isDate(a) || !U.isDate(z)) { $('#shiftErr', m.el).textContent = 'Укажите обе даты диапазона'; return; }
        if (a > z) { var t = a; a = z; z = t; }
        if (a < monthB.from) a = monthB.from;
        if (z > monthB.to) z = monthB.to;
        $('#shiftErr', m.el).textContent = '';
        setDays(function (d, on) { return on || (d >= a && d <= z); });
        syncPicker();
      };
      rep.addEventListener('click', function (e) {
        var q = e.target.closest('[data-quick]');
        if (q) {
          var kind = q.getAttribute('data-quick');
          setDays(function (d) {
            var wk = U.dayIndex(d) > 4;
            return kind === 'all' || (kind === 'work' && !wk) || (kind === 'off' && wk);
          });
          syncPicker();
          return;
        }
        if (e.target.closest('[data-range]')) { applyRange(); return; }
        var b = e.target.closest('[data-day]'); if (!b) return;
        b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
        syncPicker();
      });
      // Enter в полях диапазона отмечает дни, а не сохраняет смену
      [form.rfrom, form.rto].forEach(function (inp) {
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyRange(); } });
      });
      syncPicker();
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var base = { staffId: s.staffId, start: form.start.value, end: form.end.value, breakMin: +form.breakMin.value, note: form.note.value };
      if (!U.isTime(base.start) || !U.isTime(base.end)) { m.el.querySelector('#shiftErr').textContent = 'Укажите начало и конец'; return; }
      var p, skipped = 0;
      if (isNew) {
        var picked = pickedDays();
        if (!picked.length) { m.el.querySelector('#shiftErr').textContent = 'Выберите хотя бы один день'; return; }
        p = ready.then(function () {
          // Дни, где у сотрудника уже стоит смена с теми же часами, пропускаем — как кисть, без дублей
          var dates = picked.filter(function (d) { return !known(d).some(function (x) { return x.start === base.start && x.end === base.end; }); });
          skipped = picked.length - dates.length;
          if (!dates.length) throw new Error(picked.length > 1 ? 'Во все выбранные дни такая смена уже есть' : 'В этот день такая смена уже есть');
          // Каждый день сохраняем отдельно (не больше 4 запросов разом) и ждём все ответы. Сохранённый день сразу кладём
          // в график и снимаем с него отметку — если часть запросов упала, повторное «Сохранить» отправит только оставшиеся дни
          return eachLimited(dates, 4, function (d) {
            return Api.call('saveShift', { shift: Object.assign({ date: d }, base) }).then(function (r) {
              Admin.upsert(shifts, r.shift);
              var b = rep && rep.querySelector('[data-day="' + d + '"]');
              if (b) b.setAttribute('aria-pressed', 'false');
              return null;
            }, function (err) { return err; });
          }).then(function (errs) {
            var failed = errs.filter(Boolean);
            if (!failed.length) return dates.length;
            var done = dates.length - failed.length;
            if (done) {
              drawTable(false);
              var why = String(failed[0].message || failed[0]).replace(/[.\s]*$/, '.');
              throw new Error('Сохранено дней: ' + done + ' из ' + dates.length + '. Остальные не сохранились: ' + why + ' Нажмите «Сохранить» ещё раз — отмечены только несохранённые дни.');
            }
            throw failed[0];
          });
        });
      } else {
        p = Api.call('saveShift', { shift: Object.assign({ id: s.id, date: s.date }, base) }).then(function (r) { Admin.upsert(shifts, r.shift); return 1; });
      }
      Ui.busy(saveBtn, p).then(function (n) {
        m.close(); drawTable(false, focusBack());
        var msg = isNew ? (n > 1 ? 'Добавлено смен: ' + n : 'Смена добавлена') : 'Смена сохранена';
        if (skipped) msg += ' · пропущено дней с такой же сменой: ' + skipped;
        Ui.toast(msg);
      }).catch(function (x) {
        m.el.querySelector('#shiftErr').textContent = x.message;
        // Кнопка уже вернула прежнюю надпись — обновляем число оставшихся дней и точки сохранённых
        syncPicker();
      });
    });
    var del = m.el.querySelector('[data-del]');
    if (del) del.addEventListener('click', function () {
      Ui.busy(del, Api.call('deleteShift', { id: s.id })).then(function () {
        shifts = shifts.filter(function (x) { return x.id !== s.id; });
        m.close(); drawTable(false, focusBack()); Ui.toast('Смена удалена');
      }).catch(Ui.error);
    });
  }

  /* ---------- Копия прошлой недели ---------- */
  function copyWeek() {
    if (period.kind !== 'week') return;
    var monday = period.from, prev = U.addDays(monday, -7);
    // Выбрана команда — копируем и заменяем смены только её людей (в том числе ушедших в архив: их смены тоже её)
    var team = Admin.teamFilterName();
    var ids = team ? Admin.state.staff.filter(Admin.inTeam).map(function (s) { return s.id; }) : null;
    var hasShifts = shifts.some(function (s) { return s.date >= monday && s.date <= U.addDays(monday, 6) && (!ids || ids.indexOf(s.staffId) >= 0); });
    Ui.confirm({
      title: 'Как на прошлой неделе?',
      text: 'Скопируем смены с ' + Ui.rangeLabel(prev, U.addDays(prev, 6)) + ' на ' + Ui.rangeLabel(monday, U.addDays(monday, 6)) + (team ? ' — только команда «' + team + '».' : '.'),
      body: hasShifts ? '<label class="switch"><span><b style="font-weight:600;font-size:14px">Заменить смены этой недели' + (team ? ' у команды' : '') + '</b><br><small class="muted">Иначе добавим только недостающие</small></span><input type="checkbox" id="copyReplace"><span class="switch__track" aria-hidden="true"></span></label>' : '',
      ok: 'Скопировать',
      collect: function (box) { var c = box.querySelector('#copyReplace'); return { replace: !!(c && c.checked) }; }
    }).then(function (res) {
      if (!res) return;
      var req = { from: prev, to: monday, replace: res.replace };
      if (ids) req.staffIds = ids;
      Api.call('copyWeek', req).then(function (d) {
        Ui.toast(d.shifts.length ? 'Скопировано смен: ' + d.shifts.length : 'Всё уже было на месте');
        load();
      }).catch(Ui.error);
    });
  }

  Admin.register('schedule', { render: render, leave: leave });
})();
