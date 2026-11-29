/* «Смена» — ведомость: начислено, премии, штрафы, выдано, к выплате; выплата, Excel, печать, лист в Google-таблице (только в режиме Google). */
(function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var el, state, period = null, data = null, openRow = null;
  var seq = 0; // номер последнего запроса: ответ на устаревший (пролистали период, ушли с экрана) отбрасываем

  function render(container, st) {
    el = container; state = st;
    var pp = state.settings.payPeriod;
    // «Ведомость за эти дни» из графика — открываемся на его периоде
    var handed = state.payrollPeriod;
    delete state.payrollPeriod;
    if (Period.valid(handed)) { period = { kind: handed.kind, from: handed.from, to: handed.to, chosen: true }; openRow = null; }
    // Пока период не выбирали руками, он следует настройке «Выплаты» (раз в месяц / 2 раза в месяц)
    if (!period || (!period.chosen && period.pp !== pp)) { period = Period.payDefault(state.today, pp); period.pp = pp; }
    el.innerHTML = '<div id="payHead"></div><div class="print-only" id="payPrintHead"></div><div id="payBody"><div class="loading"><span class="spinner"></span></div></div>';
    drawHead();
    load();
  }

  function setPeriod(p) {
    period = { kind: p.kind, from: p.from, to: p.to, chosen: true };
    openRow = null; drawHead(); load();
  }
  function leave() { seq++; }
  // Данные в памяти относятся к периоду, который сейчас на экране
  function dataFits() { return !!data && data.from === period.from && data.to === period.to; }

  // Шапка перерисовывается целиком — запоминаем, какая её кнопка периода была в фокусе, и возвращаем фокус после перерисовки
  function headFocus() {
    var a = document.activeElement;
    if (!a || !a.hasAttribute || !el.contains(a)) return null;
    if (a.hasAttribute('data-pnav')) return '[data-pnav="' + a.getAttribute('data-pnav') + '"]';
    if (a.hasAttribute('data-pkind')) return '[data-pkind="' + a.getAttribute('data-pkind') + '"]';
    return null;
  }
  function restoreFocus(sel) {
    if (!sel) return;
    var b = $('#payHead ' + sel, el);
    // «Следующий период» стал недоступен или «Сегодня» пропало — фокус на соседнюю кнопку
    if (!b || b.disabled) b = $('#payHead .week-nav button:not([disabled])', el);
    if (b) b.focus();
  }

  function drawHead() {
    var isCurrent = state.today >= period.from && state.today <= period.to, focused = headFocus();
    $('#payHead', el).innerHTML = Admin.head('Зарплата', 'Ведомость за ' + esc(Ui.rangeLabel(period.from, period.to)) + (isCurrent ? ' · период идёт, суммы растут' : ''),
      Period.toolbar(period, { today: state.today, noFuture: true }) +
      Admin.teamSelect() +
      '<button class="btn btn--sm" type="button" data-csv>' + icon('download') + 'Excel</button>' +
      '<button class="btn btn--sm" type="button" data-print>' + icon('print') + 'Печать</button>' +
      // «Лист в Google» — только когда устройство работает с Google-таблицей; в облаке и демо его нет
      (state.canExport && Api.mode() === 'google' ? '<button class="btn btn--sm" type="button" data-sheet>' + icon('sheet') + '<span data-sheet-label>Лист в Google</span></button>' : ''));
    printHead();
    // Смена команды не перерисовывает шапку — фокус остаётся на списке
    Admin.bindTeamSelect($('#payHead', el), function () { printHead(); sheetLabel(); if (data) draw(true); });
    Period.bind($('#payHead', el), { today: state.today, get: function () { return period; }, onChange: setPeriod });
    $('[data-csv]', el).addEventListener('click', csv);
    $('[data-print]', el).addEventListener('click', function () { window.print(); });
    var sh = $('[data-sheet]', el);
    sheetLabel();
    if (sh) sh.addEventListener('click', function () {
      // Выбрана команда — лист только по ней, её название — в имени листа
      var req = { from: period.from, to: period.to };
      if (Admin.teamFilter()) { req.staffIds = Admin.state.staff.filter(Admin.inTeam).map(function (s) { return s.id; }); req.label = Admin.teamFilterName(); }
      Ui.busy(sh, Api.call('exportSheet', req), 'Готовим лист…').then(function (d) {
        Ui.modal({ title: 'Лист готов', sub: 'В вашей Google-таблице появился лист «' + esc(d.sheetName) + '».', body: '', foot: (d.url ? '<a class="btn btn--primary" href="' + esc(d.url) + '" target="_blank" rel="noopener">' + icon('sheet') + 'Открыть таблицу</a>' : '') + '<button class="btn" type="button" data-close>Закрыть</button>' });
      }).catch(Ui.error);
    });
    restoreFocus(focused);
  }

  // Заголовок для печати: компания, период и выбранная команда
  function printHead() {
    $('#payPrintHead', el).innerHTML = '<h2>' + esc(state.settings.businessName) + ' — ведомость</h2><p>' + esc(Ui.rangeLabel(period.from, period.to)) + (Admin.teamFilterName() ? ' · команда «' + esc(Admin.teamFilterName()) + '»' : '') + '</p>';
  }
  function sheetLabel() {
    var l = $('[data-sheet-label]', el);
    if (l) l.textContent = Admin.teamFilterName() ? 'Лист в Google: ' + Admin.teamFilterName() : 'Лист в Google';
  }

  // quiet — пересчёт после правки в окне поверх ведомости: без анимации, фокус остаётся на той же кнопке
  function load(quiet) {
    data = null;
    var my = ++seq, from = period.from, to = period.to;
    Api.call('payroll', { from: from, to: to }).then(function (d) {
      if (my !== seq || from !== period.from || to !== period.to) return; // ответ за другой период или экран уже сменили
      data = d; draw(!quiet);
    }).catch(function (e) { if (my === seq) Ui.error(e); });
  }

  // Правка в окне смен: ведомость пересчитываем, только если экран «Зарплата» всё ещё открыт
  function reloadIfHere() { if (Admin.state.view === 'payroll' && $('#payBody', el)) load(true); }
  // Кнопка «смен» в строке (.shifts-link) или «Смены и отметки» в раскрытой строке — по ней возвращаем фокус
  function daysSel(staffId, isLink) {
    var v = window.CSS && CSS.escape ? CSS.escape(staffId) : staffId;
    return (isLink ? '.shifts-link' : 'button:not(.shifts-link)') + '[data-days="' + v + '"]';
  }

  // Строки и итоги с учётом фильтра по команде (итоги считаем так же, как ядро)
  function view() {
    if (!Admin.teamFilter()) return { rows: data.rows, totals: data.totals };
    var rows = data.rows.filter(function (r) { return Admin.inTeam(r.staffId); });
    var t = { base: 0, bonus: 0, fine: 0, advance: 0, payout: 0, total: 0, paid: 0, due: 0, hours: 0, shifts: 0 };
    rows.forEach(function (r) { Object.keys(t).forEach(function (k) { t[k] += r[k]; }); });
    t.hours = Math.round(t.hours * 100) / 100;
    return { rows: rows, totals: t };
  }

  function draw(animate) {
    var body = $('#payBody', el), cur = Admin.cur();
    if (!body) return; // пока ждали ответ, перешли на другой экран
    // Ведомость перерисовывается целиком: кнопку «смен» с фокусом найдём заново после перерисовки
    var a = document.activeElement, keepFocus = a && a.hasAttribute && body.contains(a) && a.hasAttribute('data-days') ? daysSel(a.getAttribute('data-days'), a.classList.contains('shifts-link')) : '';
    if (!data) { body.innerHTML = '<div class="loading"><span class="spinner"></span></div>'; return; }
    var v = view(), t = v.totals;
    var html = '<div class="sum-cards">' +
      '<div class="card kpi"><span>' + icon('wallet') + 'Начислено</span><b id="sumTotal">' + Ui.money(t.total) + '</b><small>за ' + Ui.numRu(t.hours, 1) + ' ч и ' + t.shifts + ' ' + Ui.plural(t.shifts, 'смену', 'смены', 'смен') + '</small></div>' +
      '<div class="card kpi"><span>' + icon('check') + 'Уже выдано</span><b id="sumPaid">' + Ui.money(t.paid) + '</b><small>авансы ' + Ui.money(t.advance) + ' · выплаты ' + Ui.money(t.payout) + '</small></div>' +
      '<div class="card kpi kpi--accent"><span>' + icon('clock') + 'К выплате</span><b id="sumDue">' + Ui.money(t.due) + '</b><small>' + esc(cur) + '</small></div></div>';
    if (!v.rows.length) {
      body.innerHTML = html + '<div class="card"><div class="empty"><b>' + (Admin.teamFilter() ? 'В команде «' + esc(Admin.teamFilterName()) + '» начислений нет' : 'За период начислений нет') + '</b>Добавьте сотрудников и отметки — ведомость посчитается сама.</div></div>';
      return;
    }
    html += '<div class="table-wrap"><table class="table"><thead><tr><th>Сотрудник</th><th>Ставка</th><th class="r">Смен</th><th class="r">Часов</th><th class="r">Начислено</th><th class="r">Премии</th><th class="r">Штрафы</th><th class="r">Выдано</th><th class="r">К выплате</th><th class="no-print"></th></tr></thead><tbody>';
    v.rows.forEach(function (r) {
      var s = Admin.staffById(r.staffId) || { name: r.name, color: r.color, position: r.position };
      var dueCls = r.due < 0 ? ' due--neg' : r.due === 0 ? ' due--zero' : '';
      var warn = (r.openCount ? ' <span class="badge badge--red" title="Есть незакрытые смены — часы по ним не считаются">!</span>' : '');
      html += '<tr class="' + (openRow === r.staffId ? 'is-open' : '') + '"><td>' + Admin.who(s, r.position || '') + '</td><td class="muted">' + esc(Ui.payLabel({ rate: r.rate, payType: r.payType }, '')) + '</td>' +
        // Число смен — кнопка: открывает смены сотрудника за этот период, там их можно добавить и поправить
        '<td class="r"><button class="linklike shifts-link tnum" type="button" data-days="' + esc(r.staffId) + '" aria-label="' + esc('Смены и отметки: ' + r.name + ', ' + r.shifts + ' ' + Ui.plural(r.shifts, 'смена', 'смены', 'смен')) + '">' + r.shifts + '</button>' + (r.payType === 'month' && r.plannedShifts ? '<span class="muted"> / ' + r.plannedShifts + '</span>' : '') + '</td><td class="r">' + Ui.numRu(r.hours, 2) + warn + '</td>' +
        '<td class="r">' + Ui.money(r.base) + '</td><td class="r">' + (r.bonus ? '+' + Ui.money(r.bonus) : '—') + '</td><td class="r">' + (r.fine ? '−' + Ui.money(r.fine) : '—') + '</td><td class="r">' + (r.paid ? Ui.money(r.paid) : '—') + '</td>' +
        '<td class="r"><span class="due' + dueCls + '">' + Ui.money(r.due) + '</span></td>' +
        '<td class="actions no-print">' + (r.due > 0 ? '<button class="btn btn--sm btn--accent" type="button" data-pay="' + esc(r.staffId) + '">Выплатить</button>' : '') +
        '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-toggle="' + esc(r.staffId) + '" aria-expanded="' + (openRow === r.staffId) + '" aria-label="Премии, штрафы и авансы">' + icon(openRow === r.staffId ? 'x' : 'plus') + '</button></td></tr>';
      if (openRow === r.staffId) html += '<tr class="detail"><td colspan="10">' + detail(r) + '</td></tr>';
    });
    html += '</tbody><tfoot><tr><td>Итого</td><td></td><td class="r">' + t.shifts + '</td><td class="r">' + Ui.numRu(t.hours, 2) + '</td><td class="r">' + Ui.money(t.base) + '</td><td class="r">' + Ui.money(t.bonus) + '</td><td class="r">' + Ui.money(t.fine) + '</td><td class="r">' + Ui.money(t.paid) + '</td><td class="r">' + Ui.money(t.due) + '</td><td class="no-print"></td></tr></tfoot></table></div>' +
      '<p class="muted no-print" style="font-size:13px;margin-top:10px">К выплате = начислено + премии − штрафы − авансы и выплаты. «Выплатить» записывает выплату в этот период. Оклад считается по доле отработанных смен графика.</p>';
    body.innerHTML = html;
    bind(body);
    var back = keepFocus && $(keepFocus, body);
    if (back) back.focus();
    if (animate) {
      Ui.animIn($$('.sum-cards .kpi', body), { y: 16, stagger: .06 });
      Ui.animIn($$('tbody tr', body), { y: 8, stagger: .025, duration: .45, delay: .1 });
      Ui.counter($('#sumDue', body), t.due, function (v) { return Ui.money(v); });
      Ui.counter($('#sumTotal', body), t.total, function (v) { return Ui.money(v); });
    }
  }

  function detail(r) {
    var adj = r.adjustments.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var types = { bonus: 'badge--green', fine: 'badge--red', advance: 'badge--blue', payout: 'badge--blue' };
    var list = adj.map(function (a) {
      var sign = a.type === 'bonus' ? '+' : '−';
      return '<div class="adj"><div class="adj__main"><span class="badge ' + types[a.type] + '">' + Ui.ADJ_NAMES[a.type] + '</span><b class="tnum">' + sign + Ui.money(U.num(a.amount)) + '</b><span class="muted" style="font-size:13px">' + esc(Ui.shortDate(a.date)) + (a.note ? ' · ' + esc(a.note) : '') + '</span></div><button class="btn btn--ghost btn--icon btn--sm" type="button" data-adj-del="' + esc(a.id) + '" aria-label="Удалить запись">' + icon('trash') + '</button></div>';
    }).join('');
    var notes = [];
    if (r.lateCount) notes.push('опозданий: ' + r.lateCount + ' (' + Ui.hm(r.lateMin) + ')');
    if (r.openCount) notes.push('незакрытых смен: ' + r.openCount + ' — закройте их в табеле');
    if (r.payType === 'month') notes.push('по графику смен: ' + r.plannedShifts + ', отработано: ' + r.shifts);
    var date = state.today < period.to ? (state.today < period.from ? period.from : state.today) : period.to;
    return '<div style="display:grid;gap:10px;padding-top:6px">' +
      '<div class="row"><button class="btn btn--sm btn--tap" type="button" data-days="' + esc(r.staffId) + '">' + icon('calendar') + 'Смены и отметки</button></div>' +
      (notes.length ? '<p class="muted" style="font-size:13px">' + esc(notes.join(' · ')) + '</p>' : '') +
      '<div class="adj-list">' + (list || '<p class="muted" style="font-size:13px">Премий, штрафов и выплат за период нет</p>') + '</div>' +
      '<form class="adj-form" data-adj-form="' + esc(r.staffId) + '"><select class="input select" name="type" aria-label="Тип"><option value="bonus">Премия +</option><option value="fine">Штраф −</option><option value="advance">Аванс (выдан)</option></select>' +
      '<input class="input" name="amount" inputmode="numeric" placeholder="Сумма" aria-label="Сумма" style="width:120px">' +
      '<input class="input" name="date" type="date" value="' + date + '" min="' + period.from + '" max="' + period.to + '" aria-label="Дата">' +
      '<input class="input" name="note" placeholder="За что" maxlength="200" aria-label="Комментарий" style="flex:1;min-width:160px">' +
      '<button class="btn btn--primary btn--sm" type="submit">Добавить</button></form></div>';
  }

  function bind(body) {
    $$('[data-toggle]', body).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-toggle');
        openRow = openRow === id ? null : id;
        draw(false);
        var f = $('[data-adj-form] [name=amount]', el);
        if (f) f.focus();
      });
    });
    $$('[data-pay]', body).forEach(function (b) { b.addEventListener('click', function () { payModal(b.getAttribute('data-pay')); }); });
    // Окно «Смены сотрудника» на периоде ведомости; после правок ведомость пересчитывается
    $$('[data-days]', body).forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-days'), sel = daysSel(id, b.classList.contains('shifts-link'));
        Admin.staffDays(id, {
          from: period.from, to: period.to, step: 'period', onChange: reloadIfHere,
          // Пока окно было открыто, ведомость могла перерисоваться — фокус на новую кнопку той же строки
          onClose: function () { Ui.refocus($(sel, el)); }
        });
      });
    });
    $$('[data-adj-del]', body).forEach(function (b) {
      b.addEventListener('click', function () {
        Ui.confirm({ title: 'Удалить запись?', text: 'Сумма к выплате пересчитается.', ok: 'Удалить', danger: true }).then(function (y) {
          if (!y) return;
          Api.call('deleteAdjustment', { id: b.getAttribute('data-adj-del') }).then(function () { Ui.toast('Удалено'); load(); }).catch(Ui.error);
        });
      });
    });
    $$('[data-adj-form]', body).forEach(function (f) {
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var payload = { staffId: f.getAttribute('data-adj-form'), type: f.type.value, amount: f.amount.value, date: f.date.value, note: f.note.value };
        if (!(U.num(payload.amount) > 0)) { Ui.toast('Укажите сумму', 'error'); f.amount.focus(); return; }
        Ui.busy(f.querySelector('[type=submit]'), Api.call('saveAdjustment', { adjustment: payload }), 'Сохраняем…').then(function () {
          // Премия — она, штраф и аванс — он
          Ui.toast(Ui.ADJ_NAMES[payload.type] + ' добавлен' + (payload.type === 'bonus' ? 'а' : ''));
          load();
        }).catch(Ui.error);
      });
    });
  }

  function payModal(staffId) {
    // Таблица могла остаться от другого периода или ещё грузится — выплату по ней не записываем
    if (!dataFits()) return;
    var r = data.rows.filter(function (x) { return x.staffId === staffId; })[0];
    if (!r) return;
    var from = period.from, to = period.to; // выплата идёт в тот период, суммы которого показаны в окне
    var m = Ui.modal({
      title: 'Выплата: ' + r.name,
      sub: 'За ' + esc(Ui.rangeLabel(from, to)) + '. Начислено ' + Ui.money(r.total, Admin.cur()) + ', уже выдано ' + Ui.money(r.paid, Admin.cur()) + '.',
      body: '<form id="payForm" style="display:grid;gap:14px"><label class="field"><span>Сумма, ' + esc(Admin.cur()) + '</span><input class="input" name="amount" inputmode="numeric" value="' + r.due + '" autofocus></label>' +
        '<label class="field"><span>Комментарий</span><input class="input" name="note" maxlength="200" placeholder="Например: наличными"></label></form>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--accent" type="submit" form="payForm" id="paySave">Записать выплату</button>'
    });
    var form = m.el.querySelector('#payForm');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      Ui.busy(m.el.querySelector('#paySave'), Api.call('payOut', { staffId: staffId, from: from, to: to, amount: form.amount.value, note: form.note.value }), 'Сохраняем…').then(function (d) {
        m.close();
        Ui.toast('Выплата записана: ' + Ui.money(U.num(d.adjustment.amount), Admin.cur()));
        // Пока шёл запрос, могли сменить период или экран — тогда эти цифры на экран не ставим
        if (from !== period.from || to !== period.to || Admin.state.view !== 'payroll') return;
        seq++; // ведомость из ответа свежее любой загрузки, начатой раньше
        data = d.payroll; draw(false);
      }).catch(Ui.error);
    });
  }

  function csv() {
    if (!dataFits()) return;
    var lines = [['Сотрудник', 'Должность', 'Оплата', 'Ставка', 'Смен', 'Часов', 'Начислено', 'Премии', 'Штрафы', 'Авансы', 'Выплаты', 'К выплате']];
    var v = view();
    v.rows.forEach(function (r) {
      lines.push([r.name, r.position || '', Ui.PAY_NAMES[r.payType], r.rate, r.shifts, Ui.numRu(r.hours, 2), r.base, r.bonus, r.fine, r.advance, r.payout, r.due]);
    });
    var t = v.totals;
    lines.push(['Итого', '', '', '', t.shifts, Ui.numRu(t.hours, 2), t.base, t.bonus, t.fine, t.advance, t.payout, t.due]);
    var text = '﻿' + lines.map(function (l) { return l.map(function (c) { c = String(c); return /[;"\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(';'); }).join('\r\n');
    Ui.download('Ведомость ' + period.from + '—' + period.to + (Admin.teamFilterName() ? ' — ' + Admin.teamFilterName() : '') + '.csv', text, 'text/csv;charset=utf-8');
  }

  Admin.register('payroll', { render: render, leave: leave });
})();
