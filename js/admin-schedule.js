/* «Смена» — график недели: таблица сотрудники × дни, кисть шаблонов, редактор смены, копирование недели. */
(function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var el, state, monday, shifts = [], brush = null, painting = null, loading = false;
  var seq = 0; // номер последнего запроса недели: ответы на устаревшие запросы отбрасываем
  var brushSig = ''; // какой именно шаблон выбран кистью: индекс сдвигается, если шаблоны правили в настройках

  function render(container, st) {
    el = container; state = st;
    monday = monday || U.mondayOf(state.today);
    el.innerHTML = Admin.head('График', '', '') + '<div id="schedBrush"></div><div id="schedBody"><div class="loading"><span class="spinner"></span></div></div>';
    load();
  }
  function leave() { painting = null; seq++; clearTimeout(redrawTimer); }
  // Экран графика ещё открыт: контейнер в документе, активен «График» и его разметка на месте
  function alive() { return !!el && state.view === 'schedule' && document.documentElement.contains(el) && !!$('#schedBody', el); }

  function days() { var out = []; for (var i = 0; i < 7; i++) out.push(U.addDays(monday, i)); return out; }
  function templates() { return state.settings.templatesList || []; }

  function load() {
    if (!alive()) return;
    var my = ++seq;
    loading = true;
    clearTimeout(redrawTimer); // таблицу всё равно перерисует ответ
    drawHead();
    Api.call('range', { from: monday, to: U.addDays(monday, 6) }).then(function (d) {
      // Пока шёл запрос, перелистнули неделю или ушли с экрана — этот ответ уже не нужен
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

  function drawHead() {
    var headEl = $('.page-head', el);
    var label = Ui.rangeLabel(monday, U.addDays(monday, 6));
    var thisWeek = U.mondayOf(state.today) === monday;
    // Шапка перерисовывается целиком: запомним, на какой кнопке был фокус, чтобы вернуть его на такую же
    var a = document.activeElement, focusAttr = null;
    if (a && a !== headEl && headEl.contains(a)) {
      ['data-week', 'data-copy-week', 'data-print'].some(function (k) {
        if (!a.hasAttribute(k)) return false;
        focusAttr = '[' + k + (a.getAttribute(k) ? '="' + a.getAttribute(k) + '"' : '') + ']';
        return true;
      });
    }
    headEl.outerHTML = Admin.head('График', thisWeek ? 'Текущая неделя' : (monday > state.today ? 'Будущая неделя' : 'Прошедшая неделя'),
      '<div class="week-nav"><button class="btn btn--icon" type="button" data-week="-1" aria-label="Прошлая неделя">' + icon('left') + '</button><b>' + esc(label) + '</b><button class="btn btn--icon" type="button" data-week="1" aria-label="Следующая неделя">' + icon('right') + '</button></div>' +
      (thisWeek ? '' : '<button class="btn btn--sm" type="button" data-week="0">Сегодня</button>') +
      '<button class="btn btn--sm" type="button" data-copy-week>' + icon('copy') + 'Как на прошлой неделе</button>' +
      '<button class="btn btn--sm btn--ghost" type="button" data-print>' + icon('print') + '<span class="sr-only">Печать</span></button>');
    bindHead();
    if (focusAttr) {
      // «Сегодня» на текущей неделе пропадает — тогда фокус на первую доступную кнопку шапки
      var newHead = $('.page-head', el);
      var target = $(focusAttr, newHead) || $('.toolbar button:not([disabled])', newHead);
      if (target) target.focus();
    }
  }
  function bindHead() {
    $$('[data-week]', el).forEach(function (b) {
      b.addEventListener('click', function () {
        var v = +b.getAttribute('data-week');
        monday = v === 0 ? U.mondayOf(state.today) : U.addDays(monday, 7 * v);
        load();
      });
    });
    $('[data-copy-week]', el).addEventListener('click', copyWeek);
    $('[data-print]', el).addEventListener('click', function () { window.print(); });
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
  function chip(s, staff) {
    var br = U.num(s.breakMin);
    return '<button class="chip' + (s._pending ? ' is-pending' : '') + '" type="button" data-shift="' + esc(s.id) + '" style="--c:' + esc(staff.color) + '" title="' + esc((s.note ? s.note + ' · ' : '') + 'перерыв ' + (br ? br + ' мин' : 'нет')) + '"><span>' + esc(s.start + '–' + s.end) + '</span>' + (s.note ? '<small>' + icon('edit', 'ico--xs') + '</small>' : '') + '</button>';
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
    var staff = Admin.activeStaff();
    if (!staff.length) {
      body.innerHTML = '<div class="card"><div class="empty"><b>Сначала добавьте сотрудников</b><a class="btn btn--primary" style="margin-top:12px" href="#/staff" data-nav="staff">' + icon('plus') + 'Сотрудники</a></div></div>';
      return;
    }
    var ds = days(), tzv = Admin.tz();
    var html = '<div class="sheet"><table class="grid-table sched' + (brush !== null ? ' is-brush' : '') + '"><thead><tr><th class="col-name" scope="col">Сотрудник</th>' +
      ds.map(function (d, i) {
        var cls = (d === state.today ? 'is-today ' : '') + (i > 4 ? 'is-weekend' : '');
        return '<th scope="col" class="' + cls + '"><div class="dayhead"><span>' + esc(Ui.dow(d)) + '</span><b>' + (+d.slice(8)) + ' ' + esc(Ui.dayMon(d).split(' ')[1] || '') + '</b></div></th>';
      }).join('') + '<th class="col-total" scope="col">За неделю</th></tr></thead><tbody>';
    var dayTotals = ds.map(function () { return { people: 0, hours: 0 }; });
    staff.forEach(function (s) {
      var weekHours = 0, weekShifts = 0;
      html += '<tr><th class="col-name" scope="row">' + Admin.who(s) + '</th>';
      ds.forEach(function (d, i) {
        var list = cellShifts(s.id, d);
        if (list.length) { dayTotals[i].people++; }
        list.forEach(function (x) { var h = U.shiftHours(x, tzv); weekHours += h; weekShifts++; dayTotals[i].hours += h; });
        var cls = (d === state.today ? 'is-today ' : '') + (i > 4 ? 'is-weekend' : '');
        html += '<td class="cell ' + cls + '" data-staff="' + esc(s.id) + '" data-date="' + d + '" tabindex="0" aria-label="' + esc(cellLabel(s, d, list)) + '" aria-describedby="brushHint"><div class="cell__stack">' + list.map(function (x) { return chip(x, s); }).join('') + '</div><span class="cell__add" aria-hidden="true">' + icon('plus') + '</span></td>';
      });
      html += '<td class="col-total"><b>' + Ui.numRu(weekHours, 1) + ' ч</b><div class="muted" style="font-size:12px">' + weekShifts + ' ' + Ui.plural(weekShifts, 'смена', 'смены', 'смен') + '</div></td></tr>';
    });
    var allHours = dayTotals.reduce(function (a, b) { return a + b.hours; }, 0);
    html += '</tbody><tfoot><tr><td class="col-name">Итого по дням</td>' + dayTotals.map(function (t) { return '<td>' + t.people + ' чел · ' + Ui.numRu(t.hours, 1) + ' ч</td>'; }).join('') + '<td class="col-total"><b>' + Ui.numRu(allHours, 1) + ' ч</b></td></tr></tfoot></table></div>';
    body.innerHTML = html;
    bindTable();
    if (focusKey) {
      var back = (focusKey.shift && $('[data-shift="' + focusKey.shift + '"]', body)) || $('td.cell[data-staff="' + focusKey.staff + '"][data-date="' + focusKey.date + '"]', body);
      if (back) back.focus({ preventScroll: !focusKey.scroll });
    }
    if (animate) Ui.animIn($$('.sched tbody tr', body), { y: 10, stagger: .035, duration: .5 });
  }

  // Фокус пришёл с клавиатуры (:focus-visible). Старые браузеры без этого селектора — считаем, что да
  function keyboardFocus(x) { try { return x.matches(':focus-visible'); } catch (e) { return true; } }

  /* ---------- Клики и кисть ---------- */
  function bindTable() {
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

  /* ---------- Редактор смены ---------- */
  function editor(shift, preset) {
    var isNew = !shift;
    var tpl = templates();
    var s = shift || { staffId: preset.staffId, date: preset.date, start: tpl[0] ? tpl[0].start : '09:00', end: tpl[0] ? tpl[0].end : '18:00', breakMin: tpl[0] ? tpl[0].breakMin : 60, note: '' };
    var person = Admin.staffById(s.staffId);
    var ds = days();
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
        (isNew ? '<div class="field"><span>Те же часы ещё и в эти дни</span><div class="seg" role="group" aria-label="Дни недели" id="repeatDays">' + ds.map(function (d) { return '<button type="button" data-day="' + d + '" aria-pressed="' + (d === s.date) + '">' + esc(Ui.dow(d)) + '</button>'; }).join('') + '</div></div>' : '') +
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
    var rep = m.el.querySelector('#repeatDays');
    if (rep) rep.addEventListener('click', function (e) {
      var b = e.target.closest('[data-day]'); if (!b) return;
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var base = { staffId: s.staffId, start: form.start.value, end: form.end.value, breakMin: +form.breakMin.value, note: form.note.value };
      if (!U.isTime(base.start) || !U.isTime(base.end)) { m.el.querySelector('#shiftErr').textContent = 'Укажите начало и конец'; return; }
      var p;
      if (isNew) {
        var dates = rep ? $$('[data-day][aria-pressed="true"]', rep).map(function (b) { return b.getAttribute('data-day'); }) : [s.date];
        if (!dates.length) { m.el.querySelector('#shiftErr').textContent = 'Выберите хотя бы один день'; return; }
        // Каждый день сохраняем отдельно и ждём все ответы. Сохранённый день сразу кладём в график и снимаем
        // с него отметку — если часть запросов упала, повторное «Сохранить» отправит только оставшиеся дни, без дублей
        p = Promise.all(dates.map(function (d) {
          return Api.call('saveShift', { shift: Object.assign({ date: d }, base) }).then(function (r) {
            Admin.upsert(shifts, r.shift);
            var b = rep && rep.querySelector('[data-day="' + d + '"]');
            if (b) b.setAttribute('aria-pressed', 'false');
            return null;
          }, function (err) { return err; });
        })).then(function (errs) {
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
      } else {
        p = Api.call('saveShift', { shift: Object.assign({ id: s.id, date: s.date }, base) }).then(function (r) { Admin.upsert(shifts, r.shift); return 1; });
      }
      Ui.busy(m.el.querySelector('#shiftSave'), p).then(function (n) {
        m.close(); drawTable(false, focusBack());
        Ui.toast(isNew ? (n > 1 ? 'Добавлено смен: ' + n : 'Смена добавлена') : 'Смена сохранена');
      }).catch(function (x) { m.el.querySelector('#shiftErr').textContent = x.message; });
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
    var prev = U.addDays(monday, -7);
    var hasShifts = shifts.some(function (s) { return s.date >= monday && s.date <= U.addDays(monday, 6); });
    Ui.confirm({
      title: 'Как на прошлой неделе?',
      text: 'Скопируем смены с ' + Ui.rangeLabel(prev, U.addDays(prev, 6)) + ' на ' + Ui.rangeLabel(monday, U.addDays(monday, 6)) + '.',
      body: hasShifts ? '<label class="switch"><span><b style="font-weight:600;font-size:14px">Заменить смены этой недели</b><br><small class="muted">Иначе добавим только недостающие</small></span><input type="checkbox" id="copyReplace"><span class="switch__track" aria-hidden="true"></span></label>' : '',
      ok: 'Скопировать',
      collect: function (box) { var c = box.querySelector('#copyReplace'); return { replace: !!(c && c.checked) }; }
    }).then(function (res) {
      if (!res) return;
      Api.call('copyWeek', { from: prev, to: monday, replace: res.replace }).then(function (d) {
        Ui.toast(d.shifts.length ? 'Скопировано смен: ' + d.shifts.length : 'Всё уже было на месте');
        load();
      }).catch(Ui.error);
    });
  }

  Admin.register('schedule', { render: render, leave: leave });
})();
