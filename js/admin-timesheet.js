/* «Смена» — табель: сетка месяца (часы по дням) и список отметок, ручные правки. */
(function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var el, state, month, view = 'grid', filter = '', data = null;
  var seq = 0; // номер последнего запроса: ответ на устаревший (пролистали месяц, ушли с экрана) отбрасываем

  function render(container, st) {
    el = container; state = st;
    month = month || state.today.slice(0, 7);
    el.innerHTML = '<div id="tsHead"></div><div id="tsBody"><div class="loading"><span class="spinner"></span></div></div>';
    drawHead();
    load();
  }
  function bounds() { return U.monthBounds(month); }
  function leave() { seq++; }

  // Шапка перерисовывается целиком — запоминаем, какая её кнопка была в фокусе, и возвращаем фокус после перерисовки
  function headFocus() {
    var a = document.activeElement, keys = ['data-m', 'data-view', 'data-team-filter', 'data-filter'];
    if (!a || !a.hasAttribute || !el.contains(a)) return null;
    for (var i = 0; i < keys.length; i++) if (a.hasAttribute(keys[i])) return { key: keys[i], val: a.getAttribute(keys[i]) };
    return null;
  }
  function restoreFocus(f) {
    if (!f) return;
    var b = $('#tsHead [' + f.key + '="' + f.val + '"]', el);
    // «Следующий месяц» стал недоступен — фокус на соседнюю кнопку
    if (b && b.disabled) b = b.parentNode.querySelector('button:not([disabled])');
    if (b) b.focus();
  }

  function drawHead() {
    var b = bounds(), focused = headFocus();
    // Список сотрудников — только из выбранной команды; выбранный человек из другой команды сбрасывается
    if (filter && !Admin.inTeam(filter)) filter = '';
    var staffOpts = '<option value="">Все сотрудники</option>' + state.staff.filter(Admin.inTeam).sort(function (a, c) { return a.name.localeCompare(c.name, 'ru'); }).map(function (s) { return '<option value="' + esc(s.id) + '"' + (filter === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('');
    $('#tsHead', el).innerHTML = Admin.head('Табель', 'Кто сколько отработал: ' + esc(Ui.rangeLabel(b.from, b.to)) + (Admin.teamFilterName() ? ' · команда «' + esc(Admin.teamFilterName()) + '»' : ''),
      '<div class="week-nav"><button class="btn btn--icon" type="button" data-m="-1" aria-label="Прошлый месяц">' + icon('left') + '</button><b style="text-transform:capitalize">' + esc(Ui.monthLabel(month)) + '</b><button class="btn btn--icon" type="button" data-m="1" aria-label="Следующий месяц"' + (month >= state.today.slice(0, 7) ? ' disabled' : '') + '>' + icon('right') + '</button></div>' +
      '<div class="seg" role="group" aria-label="Вид"><button type="button" data-view="grid" aria-pressed="' + (view === 'grid') + '">' + icon('table') + '<span class="sr-only">Сетка</span></button><button type="button" data-view="list" aria-pressed="' + (view === 'list') + '">' + icon('list') + '<span class="sr-only">Список</span></button></div>' +
      Admin.teamSelect() +
      (view === 'list' ? '<select class="input select" style="min-height:40px;width:auto" data-filter aria-label="Сотрудник">' + staffOpts + '</select>' : '') +
      '<button class="btn btn--sm" type="button" data-csv>' + icon('download') + 'Excel</button>' +
      '<button class="btn btn--primary btn--sm" type="button" data-add>' + icon('plus') + 'Отметка</button>');
    $$('[data-m]', el).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var p = month.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + (+btn.getAttribute('data-m')), 1));
        month = d.getUTCFullYear() + '-' + U.pad(d.getUTCMonth() + 1);
        drawHead(); load();
      });
    });
    $$('[data-view]', el).forEach(function (btn) { btn.addEventListener('click', function () { view = btn.getAttribute('data-view'); drawHead(); draw(true); }); });
    var f = $('[data-filter]', el);
    if (f) f.addEventListener('change', function () { filter = f.value; draw(true); });
    Admin.bindTeamSelect($('#tsHead', el), function () { drawHead(); draw(true); });
    $('[data-csv]', el).addEventListener('click', csv);
    $('[data-add]', el).addEventListener('click', function () { Admin.entryEditor(null, { staffId: filter || '', date: month === state.today.slice(0, 7) ? state.today : bounds().to }, afterSave); });
    restoreFocus(focused);
  }

  // quiet — перезагрузка после правки в окне поверх табеля: без анимации строк, фокус и прокрутка сетки остаются на месте
  function load(quiet) {
    data = null;
    var b = bounds(), my = ++seq;
    Api.call('range', { from: b.from, to: b.to }).then(function (d) {
      if (my !== seq || b.from !== bounds().from) return; // ответ за другой месяц или экран уже сменили
      data = d;
      d.staff.forEach(function (s) { Admin.upsert(state.staff, s); });
      draw(!quiet);
    }).catch(function (e) { if (my === seq) Ui.error(e); });
  }
  function afterSave() { load(); }
  // Правка в окне «Смены сотрудника»: табель пересчитываем, только если он всё ещё на экране
  function reloadIfHere() { if (Admin.state.view === 'timesheet' && $('#tsBody', el)) load(true); }

  function rows() {
    var b = bounds(), now = Date.now();
    return state.staff.map(function (s) {
      var days = SmenaCore.staffDays(s, b.from, b.to, data.shifts, data.entries, state.settings, now);
      var has = days.some(function (d) { return d.entries.length || d.plan.length; });
      return { staff: s, days: days, has: has };
    }).filter(function (r) { return (r.staff.active === '1' || r.has) && Admin.inTeam(r.staff); }).sort(function (a, c) { return a.staff.name.localeCompare(c.staff.name, 'ru'); });
  }

  function draw(animate) {
    var body = $('#tsBody', el);
    if (!body) return; // пока ждали ответ, перешли на другой экран
    if (!data) { body.innerHTML = '<div class="loading"><span class="spinner"></span></div>'; return; }
    if (view === 'grid') drawGrid(body, animate); else drawList(body, animate);
  }

  function cellHtml(d) {
    var today = state.today;
    if (d.stale) return '<span class="tv tv--miss" title="Смена не закрыта">?</span>';
    if (d.open && !d.hours) return '<span class="tv tv--open" title="Сейчас на смене">идёт</span>';
    if (d.hours > 0 && !d.byPlan) return '<span class="tv" style="--k:' + Math.min(1, d.hours / 12).toFixed(2) + '">' + Ui.numRu(d.hours, 1) + '</span>' + (d.lateMin ? '<i class="tv__late" title="Опоздание ' + d.lateMin + ' мин"></i>' : '');
    if (d.byPlan) return '<span class="tv tv--plan" title="По графику, без отметки">' + Ui.numRu(d.hours, 1) + '</span>';
    if (d.plan.length && d.date < today) return '<span class="tv tv--miss" title="Был в графике, но не отметился">нет</span>';
    if (d.plan.length) return '<span class="tv tv--plan" title="По графику ' + esc(d.plan.map(function (p) { return p.start + '–' + p.end; }).join(', ')) + '">' + Ui.numRu(d.planHours, 1) + '</span>';
    return '';
  }

  // Что озвучит экранный диктор: те же состояния, что и в cellHtml
  function cellLabel(d) {
    if (d.stale) return 'смена не закрыта';
    if (d.open && !d.hours) return 'сейчас на смене';
    if (d.hours > 0 && !d.byPlan) return Ui.numRu(d.hours, 1) + ' ч' + (d.lateMin ? ', опоздание ' + Ui.hm(d.lateMin) : '');
    if (d.byPlan) return 'по графику без отметки, ' + Ui.numRu(d.hours, 1) + ' ч';
    if (d.plan.length && d.date < state.today) return 'не вышел: был в графике, но не отметился';
    if (d.plan.length) return 'по графику ' + d.plan.map(function (p) { return p.start + '–' + p.end; }).join(', ') + ', ' + Ui.numRu(d.planHours, 1) + ' ч';
    return 'нет смены';
  }

  // Имя в первой колонке — кнопка: открывает «Смены сотрудника» за этот месяц.
  // Внутри <button> допустимы только строчные элементы, поэтому разметка своя, а не Admin.who
  function nameButton(s) {
    return '<button class="linklike ts-name" type="button" data-ts-staff="' + esc(s.id) + '">' +
      '<span class="who">' + Ui.avatar(s, 'sm') + '<span class="ts-name__text"><span class="who__name">' + esc(s.name) + '</span>' +
      '<span class="who__sub">' + esc(s.position || Ui.PAY_NAMES[s.payType] || '') + '</span></span></span>' +
      '<span class="sr-only">: смены за месяц</span></button>';
  }

  // Селекторы кнопки с именем и клетки дня — по ним фокус возвращается после перерисовки сетки
  function cssVal(v) { return window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'); }
  function nameSel(staffId) { return '[data-ts-staff="' + cssVal(staffId) + '"]'; }
  function cellSel(staffId, date) { return 'td.tcell[data-staff="' + cssVal(staffId) + '"][data-date="' + cssVal(date) + '"]'; }

  // Что было в фокусе внутри сетки — после перерисовки вернём фокус на ту же кнопку или клетку
  function gridFocusSel(body) {
    var a = document.activeElement;
    if (!a || !a.getAttribute || !body.contains(a)) return '';
    if (a.hasAttribute('data-ts-staff')) return nameSel(a.getAttribute('data-ts-staff'));
    if (a.matches('td.tcell')) return cellSel(a.getAttribute('data-staff'), a.getAttribute('data-date'));
    return '';
  }

  function openStaff(staffId) {
    var b = bounds();
    Admin.staffDays(staffId, {
      from: b.from, to: b.to, step: 'month', onChange: reloadIfHere,
      // Сетка могла перерисоваться, пока окно было открыто, — фокус на новую кнопку с тем же именем
      onClose: function () { Ui.refocus($(nameSel(staffId), el)); }
    });
  }

  // Окно дня — общее с «Сменами сотрудника» (Admin.dayEditor). Оно правит data.shifts и data.entries
  // на месте, поэтому после каждой правки сетку достаточно перерисовать без запроса к серверу
  function openDay(td) {
    if (!data) return; // идёт перезагрузка после правки — данных пока нет
    var staffId = td.getAttribute('data-staff'), date = td.getAttribute('data-date');
    Admin.dayEditor(staffId, date, data, function () { draw(false); }, {
      // extra.onClose: окно закрылось. Клетку, с которой его открыли, перерисовка могла заменить новой
      onClose: function () { Ui.refocus($(cellSel(staffId, date), el)); }
    });
  }

  function drawGrid(body, animate) {
    var list = rows(), b = bounds(), ds = U.eachDay(b.from, b.to);
    if (!list.length) { body.innerHTML = '<div class="card"><div class="empty"><b>Пока пусто</b>Добавьте сотрудников и смены.</div></div>'; return; }
    // Тихая перерисовка (после правки) оставляет прокрутку сетки и фокус там, где был админ
    var oldSheet = !animate && $('.sheet', body), keepScroll = oldSheet ? { left: oldSheet.scrollLeft, top: oldSheet.scrollTop } : null;
    var focusSel = gridFocusSel(body);
    var html = '<div class="sheet"><table class="grid-table ts"><thead><tr><th class="col-name" scope="col">Сотрудник</th>' +
      ds.map(function (d) {
        var we = U.dayIndex(d) > 4;
        return '<th scope="col" class="tday' + (d === state.today ? ' is-today' : '') + (we ? ' is-weekend' : '') + '">' + (+d.slice(8)) + '<span>' + esc(Ui.dow(d)) + '</span></th>';
      }).join('') + '<th class="col-total" scope="col">Часов</th><th class="col-total" scope="col">Смен</th></tr></thead><tbody>';
    var totalH = 0, totalS = 0;
    list.forEach(function (r) {
      var h = 0, sh = 0, late = 0;
      html += '<tr><th class="col-name" scope="row">' + nameButton(r.staff) + '</th>';
      r.days.forEach(function (d) {
        h += d.hours; if (d.worked) sh++; if (d.lateMin) late++;
        var we = U.dayIndex(d.date) > 4;
        html += '<td class="tcell' + (d.date === state.today ? ' is-today' : '') + (we ? ' is-weekend' : '') + '" data-staff="' + esc(r.staff.id) + '" data-date="' + d.date + '" tabindex="0" aria-label="' + esc(r.staff.name + ', ' + Ui.dayMon(d.date) + ': ' + cellLabel(d)) + '">' + cellHtml(d) + '</td>';
      });
      totalH += h; totalS += sh;
      // Итоги часов и смен — тоже кнопки: открывают «Смены сотрудника», где их можно добавить и поправить
      var openLabel = esc('Смены за месяц: ' + r.staff.name + ', ' + sh + ' ' + Ui.plural(sh, 'смена', 'смены', 'смен') + ', ' + Ui.numRu(h, 1) + ' ч');
      html += '<td class="col-total"><button class="linklike shifts-link tnum" type="button" data-ts-staff="' + esc(r.staff.id) + '" aria-label="' + openLabel + '"><b>' + Ui.numRu(h, 1) + '</b></button>' + (late ? '<div style="font-size:11.5px;color:var(--amber)">опозданий ' + late + '</div>' : '') + '</td>' +
        '<td class="col-total"><button class="linklike shifts-link tnum" type="button" data-ts-staff="' + esc(r.staff.id) + '" aria-label="' + openLabel + '">' + sh + '</button></td></tr>';
    });
    html += '</tbody><tfoot><tr><td class="col-name">Итого</td>' + ds.map(function () { return '<td></td>'; }).join('') + '<td class="col-total"><b>' + Ui.numRu(totalH, 1) + '</b></td><td class="col-total"><b>' + totalS + '</b></td></tr></tfoot></table></div>' +
      '<div class="legend"><span><i class="tv" style="--k:.6">8</i>часы по отметкам</span><span><i class="tv tv--plan">8</i>по графику</span><span><i class="tv tv--miss">нет</i>не вышел</span><span><i class="tv tv--miss">?</i>не закрыта</span><span><i class="tv__late" style="position:static;display:inline-block"></i>опоздание</span></div>';
    body.innerHTML = html;
    var table = $('.ts', body);
    table.addEventListener('click', function (e) {
      var nb = e.target.closest('[data-ts-staff]');
      if (nb) { openStaff(nb.getAttribute('data-ts-staff')); return; }
      var td = e.target.closest('td.tcell');
      if (td) openDay(td);
    });
    table.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('td.tcell')) { e.preventDefault(); openDay(e.target); } });
    var todayTh = $('th.is-today', body), sheet = $('.sheet', body);
    if (keepScroll && sheet) { sheet.scrollLeft = keepScroll.left; sheet.scrollTop = keepScroll.top; }
    // Прокрутить к сегодняшнему дню
    else if (todayTh && sheet) sheet.scrollLeft = Math.max(0, todayTh.offsetLeft - sheet.clientWidth / 2);
    var back = focusSel && $(focusSel, body);
    if (back) try { back.focus({ preventScroll: !!keepScroll }); } catch (x) { back.focus(); }
    if (animate) Ui.animIn($$('.ts tbody tr', body), { y: 10, stagger: .03, duration: .5 });
  }

  function drawList(body, animate) {
    var tzv = Admin.tz(), roundMin = U.num(state.settings.roundMinutes);
    var list = data.entries.filter(function (e) { return e.date >= bounds().from && (!filter || e.staffId === filter) && Admin.inTeam(e.staffId); }).sort(function (a, c) { return a.inAt < c.inAt ? 1 : -1; });
    if (!list.length) { body.innerHTML = '<div class="card"><div class="empty"><b>Отметок нет</b>Сотрудники отмечаются со своих телефонов, а вы можете добавить отметку вручную.</div></div>'; return; }
    var now = Date.now();
    var html = '<div class="table-wrap"><table class="table"><thead><tr><th>Дата</th><th>Сотрудник</th><th>План</th><th class="r">Пришёл</th><th class="r">Ушёл</th><th class="r">Часы</th><th>Отметка</th><th>Заметка</th><th></th></tr></thead><tbody>';
    list.forEach(function (e) {
      var s = Admin.staffOf(e.staffId, e.staffName);
      // Смены этого сотрудника на дату отметки (сотрудника может не быть в списке — фильтр по id всё равно работает)
      var plan = data.shifts.filter(function (x) { return x.staffId === e.staffId && x.date === e.date; });
      var dur = '';
      if (e.outAt) {
        var mins = (U.parseMs(e.outAt) - U.parseMs(e.inAt)) / 60000;
        if (roundMin) mins = Math.round(mins / roundMin) * roundMin;
        dur = Ui.numRu(mins / 60, 2);
      } else dur = SmenaCore.entryStale(e, plan, state.settings, now) ? '<span class="badge badge--red">не закрыта</span>' : '<span class="badge badge--green"><span class="dot dot--live"></span>идёт</span>';
      var late = '';
      if (plan.length) {
        var lm = Math.round((U.parseMs(e.inAt) - U.shiftSpan(plan[0], tzv).start) / 60000);
        if (lm > U.num(state.settings.lateGrace)) late = ' <span class="badge badge--amber">+' + Ui.hm(lm) + '</span>';
      }
      var src = e.source === 'worker' ? (e.inGeo ? icon('pin') + ' с телефона' : 'с телефона') : 'админ';
      if (e.edited === '1' && e.source === 'worker') src += ' · исправлено';
      html += '<tr><td>' + esc(Ui.dow(e.date) + ', ' + Ui.shortDate(e.date)) + '</td><td>' + Admin.who(s, false) + '</td><td class="muted">' + esc(plan.map(function (p) { return p.start + '–' + p.end; }).join(', ') || 'вне графика') + '</td>' +
        '<td class="r">' + Ui.timeOf(e.inAt, tzv) + late + '</td><td class="r">' + (e.outAt ? Ui.timeOf(e.outAt, tzv) : '—') + '</td><td class="r">' + dur + '</td>' +
        '<td class="muted" style="font-size:13px"><span class="row" style="gap:4px;flex-wrap:nowrap">' + src + '</span></td><td class="muted" style="max-width:220px;overflow:hidden;text-overflow:ellipsis">' + esc(e.note || '') + '</td>' +
        '<td class="actions"><button class="btn btn--ghost btn--icon btn--sm" type="button" data-edit="' + esc(e.id) + '" aria-label="Изменить отметку">' + icon('edit') + '</button></td></tr>';
    });
    html += '</tbody></table></div>';
    body.innerHTML = html;
    $$('[data-edit]', body).forEach(function (b) {
      b.addEventListener('click', function () { if (!data) return; Admin.entryEditor(data.entries.filter(function (x) { return x.id === b.getAttribute('data-edit'); })[0], null, afterSave); });
    });
    if (animate) Ui.animIn($$('tbody tr', body), { y: 8, stagger: .015, duration: .4 });
  }

  function csv() {
    if (!data) return;
    var b = bounds(), ds = U.eachDay(b.from, b.to);
    var lines = [['Сотрудник', 'Должность'].concat(ds.map(function (d) { return Ui.shortDate(d); })).concat(['Часов', 'Смен', 'Опозданий'])];
    rows().forEach(function (r) {
      var h = 0, sh = 0, late = 0;
      var cells = r.days.map(function (d) { h += d.hours; if (d.worked) sh++; if (d.lateMin) late++; return d.hours ? Ui.numRu(d.hours, 2) : (d.plan.length && d.date < state.today && !d.entries.length ? 'Н' : ''); });
      lines.push([r.staff.name, r.staff.position || ''].concat(cells).concat([Ui.numRu(h, 2), sh, late]));
    });
    var text = '﻿' + lines.map(function (l) { return l.map(function (c) { c = String(c); return /[;"\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(';'); }).join('\r\n');
    Ui.download('Табель ' + month + (Admin.teamFilterName() ? ' — ' + Admin.teamFilterName() : '') + '.csv', text, 'text/csv;charset=utf-8');
  }

  Admin.register('timesheet', { render: render, leave: leave });
})();
