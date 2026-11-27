/* «Смена» — окно «Смены сотрудника» за период и общее окно дня.
   Admin.staffDays: календарь периода, сводка, выбор пропущенных дней и пакет отметок одним запросом (saveEntries).
   Admin.dayEditor: смены графика и отметки одного дня, «Отработал по графику». Его открывают табель, это окно и главная.
   Расчёт дней — SmenaCore.staffDays, как в табеле и ведомости. */
(function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var BREAKS = [0, 15, 30, 45, 60, 90, 120];
  var MAX_BATCH = 62; // столько отметок ядро принимает за один запрос
  var DOW = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  // Ui.modal возвращает фокус на кнопку, открывшую окно, в конце анимации закрытия (0,22 с).
  // Если этой кнопки уже нет (окно перерисовалось), фокус ставим сами чуть позже
  var REFOCUS_MS = 320;

  function settings() { return Admin.state.settings; }
  function templates() { return settings().templatesList || []; }
  // «Сегодня» считаем заново: страница могла пережить полночь, а ядро считает дни от текущего времени
  function todayNow() { return U.localDate(Date.now(), Admin.tz()); }
  function spans(list) { return list.map(function (sh) { return sh.start + '–' + sh.end; }).join(', '); }
  function shiftsWord(n) { return Ui.plural(n, 'смену', 'смены', 'смен'); }
  function daysWord(n) { return Ui.plural(n, 'день', 'дня', 'дней'); }
  function alive(m) { return !!(m && m.el.parentNode); }
  function later(fn) { setTimeout(fn, REFOCUS_MS); }

  // Понятный текст, если сервер или скрипт таблицы ещё не знают пакетного действия
  function batchError(x) {
    var msg = x && x.message ? String(x.message) : String(x);
    if (msg !== 'Неизвестное действие') return msg;
    return Api.mode() === 'google'
      ? 'Скрипт вашей Google-таблицы устарел: обновите Code.gs (README, раздел «Своя Google-таблица»), чтобы добавлять смены пакетом. Пока добавьте их по одной через окно дня.'
      : 'Сервер ещё не умеет добавлять смены пакетом. Добавьте их по одной через окно дня или попробуйте позже.';
  }

  // Что нарисовать в клетке дня и что прочитать экранному диктору — те же правила, что в табеле
  function dayState(d, today) {
    if (d.stale) return { html: '<span class="tv tv--miss">?</span>', label: d.bad ? 'время отметки испорчено, исправьте его' : 'смена не закрыта' };
    if (d.open && !d.hours) return { html: '<span class="tv tv--open">идёт</span>', label: 'сейчас на смене' };
    if (d.hours > 0 && !d.byPlan) {
      return {
        html: '<span class="tv" style="--k:' + Math.min(1, d.hours / 12).toFixed(2) + '">' + Ui.numRu(d.hours, 1) + '</span>' + (d.lateMin ? '<i class="tv__late"></i>' : ''),
        // Ui.hm для целых часов оставляет пробел в конце («2 ч ») — перед запятой в подписи он лишний
        label: 'отработано ' + Ui.numRu(d.hours, 1) + ' ч' + (d.lateMin ? ', опоздание ' + Ui.hm(d.lateMin).trim() : '')
      };
    }
    if (d.byPlan) return { html: '<span class="tv tv--plan">' + Ui.numRu(d.hours, 1) + '</span>', label: 'засчитано по графику ' + spans(d.plan) + ', без отметки' };
    if (d.plan.length && d.date < today) return { html: '<span class="tv tv--miss">нет</span>', label: 'не вышел: по графику ' + spans(d.plan) };
    if (d.plan.length) return { html: '<span class="tv tv--plan">' + Ui.numRu(d.planHours, 1) + '</span>', label: 'по графику ' + spans(d.plan) + ', без отметки' };
    if (d.entries.length) return { html: '<span class="tv" style="--k:0">0</span>', label: 'есть отметка, 0 ч' };
    return { html: '', label: 'выходной' };
  }

  // Самое частое время смен сотрудника за период; если смен нет — первый шаблон или 09:00–18:00
  function usualTime(staffId, shifts, from, to) {
    var counts = {}, best = null;
    shifts.forEach(function (sh) {
      if (sh.staffId !== staffId || sh.date < from || sh.date > to || !U.isTime(sh.start) || !U.isTime(sh.end)) return;
      var k = sh.start + '|' + sh.end;
      counts[k] = (counts[k] || 0) + 1;
      if (!best || counts[k] > counts[best]) best = k;
    });
    if (best) return { start: best.split('|')[0], end: best.split('|')[1] };
    var t = templates()[0];
    return t ? { start: t.start, end: t.end } : { start: '09:00', end: '18:00' };
  }

  // Соседний период: расчётный (месяц или половина месяца — как в «Зарплате») или календарный месяц
  function stepPeriod(p, dir, step) {
    var edge = dir < 0 ? U.addDays(p.from, -1) : U.addDays(p.to, 1);
    if (step === 'month') return U.monthBounds(edge.slice(0, 7));
    return U.periodOf(edge, settings().payPeriod);
  }

  /* =========================================================
     Окно «Смены сотрудника»
     ========================================================= */
  // opts: { from, to, step: 'period' | 'month', onChange, onClose } — onChange вызывается после каждой правки,
  // onClose — когда окно закрыто: экран под окном мог перерисоваться, и вернуть фокус на кнопку может только он сам
  function staffDays(staffId, opts) {
    opts = opts || {};
    var state = Admin.state;
    var step = opts.step === 'month' ? 'month' : 'period';
    var period = U.isDate(opts.from) && U.isDate(opts.to) && opts.from <= opts.to ? { from: opts.from, to: opts.to } : U.periodOf(todayNow(), state.settings.payPeriod);
    var data = null, byDate = {}, seq = 0;
    var picking = false, picked = {}, useSchedule = true, saving = false;
    // Поля «Пришёл / Ушёл», которые пользователь уже правил: их время больше не подставляем
    var touched = { inTime: false, outTime: false };
    var formId = 'sdf' + Math.random().toString(36).slice(2, 8);
    var s0 = Admin.staffOf(staffId);
    var m = Ui.modal({
      title: 'Смены: ' + s0.name,
      sub: esc(s0.position || Ui.PAY_NAMES[s0.payType] || ''),
      wide: true,
      body: '<div class="sd-tools">' +
        '<div class="week-nav sd-nav"><button class="btn btn--icon" type="button" data-sd-p="-1" aria-label="' + (step === 'month' ? 'Прошлый месяц' : 'Прошлый период') + '">' + icon('left') + '</button>' +
        '<b data-sd-label></b><button class="btn btn--icon" type="button" data-sd-p="1" aria-label="' + (step === 'month' ? 'Следующий месяц' : 'Следующий период') + '">' + icon('right') + '</button></div>' +
        '<button class="btn btn--sm btn--tap sd-pick-toggle" type="button" data-sd-pick aria-pressed="false" autofocus>' + icon('check') + 'Отметить отработанные дни</button></div>' +
        '<div data-sd-main><div class="loading"><span class="spinner"></span></div></div>' +
        '<div data-sd-pickbox></div>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Закрыть</button>',
      onClose: opts.onClose
    });
    m.el.querySelector('.modal__box').classList.add('sd-box');
    var person = function () { return Admin.staffOf(staffId); };
    var canPick = function (d) { return !!d && d.date <= todayNow() && !d.entries.length; };

    function updateNav() {
      $('[data-sd-label]', m.el).textContent = Ui.rangeLabel(period.from, period.to);
      // В будущее — не дальше следующего периода: там можно разве что поправить график
      var next = $('[data-sd-p="1"]', m.el), wasFocused = document.activeElement === next;
      next.disabled = period.from > todayNow();
      if (next.disabled && wasFocused) $('[data-sd-p="-1"]', m.el).focus();
    }

    function load() {
      var my = ++seq, from = period.from, to = period.to;
      data = null;
      drawMain(false);
      Api.call('range', { from: from, to: to }).then(function (d) {
        if (my !== seq || !alive(m)) return; // окно закрыли или перелистнули период — ответ уже не нужен
        d.staff.forEach(function (x) { Admin.upsert(state.staff, x); });
        data = d;
        drawMain(true);
        applyUsualTime();
      }).catch(function (e) {
        if (my !== seq || !alive(m)) return;
        $('[data-sd-main]', m.el).innerHTML = '<div class="empty"><b>Не удалось загрузить смены</b>' + esc(e.message) +
          '<div class="row" style="justify-content:center;margin-top:12px"><button class="btn btn--sm btn--tap" type="button" data-sd-retry>' + icon('refresh') + 'Повторить</button></div></div>';
      });
    }

    function drawMain(animate) {
      var box = $('[data-sd-main]', m.el);
      if (!box) return;
      if (!data) { box.innerHTML = '<div class="loading"><span class="spinner"></span></div>'; updatePick(); return; }
      var s = person(), today = todayNow();
      var days = SmenaCore.staffDays(s, period.from, period.to, data.shifts, data.entries, state.settings, Date.now());
      byDate = {};
      days.forEach(function (d) { byDate[d.date] = d; });
      // Выбранный день мог получить отметку (через окно дня) — снимаем его с выбора
      Object.keys(picked).forEach(function (k) { if (!canPick(byDate[k])) delete picked[k]; });
      var worked = 0, hours = 0, planned = 0, open = 0;
      days.forEach(function (d) { if (d.worked) worked++; hours += d.hours; if (d.plan.length) planned++; if (d.stale) open++; });
      // Кнопка дня с фокусом пропадёт при перерисовке — вернём фокус на тот же день
      var a = document.activeElement, focusDate = a && box.contains(a) && a.getAttribute ? a.getAttribute('data-date') : '';
      var html = '<div class="money__grid sd-sum">' +
        '<div class="money__cell"><span>Смен</span><b>' + worked + '</b></div>' +
        '<div class="money__cell"><span>Часов</span><b>' + Ui.numRu(hours, 2) + '</b></div>' +
        '<div class="money__cell"><span>По графику</span><b>' + planned + '</b></div></div>' +
        (s.payType === 'month' ? '<div class="alert alert--info sd-alert">' + icon('wallet') + '<div>Оклад считается по доле смен графика, сверх графика не доплачивается — для доплаты добавьте премию в «Зарплате».</div></div>' : '') +
        (open ? '<div class="alert alert--red sd-alert">' + icon('alert') + '<div>Незакрытых смен: ' + open + '. Нажмите на день со знаком «?» и укажите уход — до этого часы не считаются.</div></div>' : '') +
        calendarHtml(today) +
        '<div class="legend sd-legend"><span><i class="tv" style="--k:.6">8</i>отработано</span><span><i class="tv tv--plan">8</i>по графику</span><span><i class="tv tv--miss">нет</i>не вышел</span><span><i class="tv tv--miss">?</i>не закрыта</span><span><i class="tv__late" style="position:static;display:inline-block"></i>опоздание</span></div>';
      box.innerHTML = html;
      if (focusDate) { var back = $('.sd-day[data-date="' + focusDate + '"]', box); if (back) back.focus(); }
      updatePick();
      if (animate) Ui.animIn($$('.sd-day', box), { y: 8, stagger: .008, duration: .4 });
    }

    function calendarHtml(today) {
      var first = U.mondayOf(period.from), last = U.addDays(U.mondayOf(period.to), 6);
      var html = '<div class="sd-cal' + (picking ? ' is-picking' : '') + '" role="group" aria-label="' + esc('Дни: ' + Ui.rangeLabel(period.from, period.to)) + '">' +
        DOW.map(function (w, i) { return '<span class="sd-dow' + (i > 4 ? ' is-weekend' : '') + '" aria-hidden="true">' + w + '</span>'; }).join('');
      U.eachDay(first, last).forEach(function (date) {
        var d = byDate[date], we = U.dayIndex(date) > 4, num = '<span class="sd-day__num">' + (+date.slice(8)) + '</span>';
        // Дни соседних периодов — для ориентира, без кнопки
        if (!d) { html += '<span class="sd-day sd-day--out' + (we ? ' is-weekend' : '') + '" aria-hidden="true">' + num + '</span>'; return; }
        var ds = dayState(d, today), pick = picking && canPick(d);
        var cls = (date === today ? ' is-today' : '') + (we ? ' is-weekend' : '') + (picking && !pick ? ' is-locked' : '');
        // В режиме выбора недоступный день не выбирается, а открывает окно дня — говорим об этом диктору
        var label = Ui.dayMonLong(date) + (date === today ? ', сегодня' : '') + ': ' + ds.label + (picking && !pick ? ', выбрать нельзя — откроется окно дня' : '');
        html += '<button type="button" class="sd-day' + cls + '" data-date="' + date + '" aria-label="' + esc(label) + '"' + (pick ? ' aria-pressed="' + !!picked[date] + '"' : '') + '>' +
          num + '<span class="sd-day__val">' + ds.html + '</span>' + (pick ? '<span class="sd-day__check" aria-hidden="true">' + icon('check') + '</span>' : '') + '</button>';
      });
      return html + '</div>';
    }

    /* ----- Режим «Отметить отработанные дни» ----- */
    function pickedDates() { return Object.keys(picked).filter(function (k) { return picked[k]; }).sort(); }

    function setPicking(on) {
      if (saving) return;
      picking = on;
      if (!on) picked = {};
      var t = $('[data-sd-pick]', m.el);
      t.setAttribute('aria-pressed', String(on));
      drawPickBox();
      drawFoot();
      drawMain(false);
      if (on) Ui.animIn($$('[data-sd-pickbox] .sd-pick', m.el), { y: 12 });
    }

    // Время «Пришёл / Ушёл» по умолчанию — самое частое в графике периода. Режим выбора могли включить,
    // пока дни ещё грузились, а период — перелистнуть: после загрузки подставляем время заново,
    // но только в поля, которые пользователь не трогал
    function applyUsualTime() {
      var form = picking ? $('#' + formId, m.el) : null;
      if (!form || !data) return;
      var t = usualTime(staffId, data.shifts, period.from, period.to);
      if (!touched.inTime) form.inTime.value = t.start;
      if (!touched.outTime) form.outTime.value = t.end;
    }

    function drawPickBox() {
      var box = $('[data-sd-pickbox]', m.el);
      if (!picking) { box.innerHTML = ''; return; }
      // Форма собирается заново — время в ней снова «по графику», пока его не поправят
      touched = { inTime: false, outTime: false };
      var t = usualTime(staffId, data ? data.shifts : [], period.from, period.to);
      box.innerHTML = '<form class="sd-pick" id="' + formId + '" novalidate>' +
        '<p class="sd-pick__info" data-sd-info></p>' +
        '<label class="switch"><span><b class="sd-switch__title">Брать время из графика, где оно есть</b><br><small class="muted">Остальным дням — общее время ниже</small></span><input type="checkbox" name="useSchedule"' + (useSchedule ? ' checked' : '') + '><span class="switch__track" aria-hidden="true"></span></label>' +
        '<div class="sd-times"><label class="field"><span>Пришёл</span><input class="input" type="time" name="inTime" value="' + esc(t.start) + '"></label>' +
        '<label class="field"><span>Ушёл</span><input class="input" type="time" name="outTime" value="' + esc(t.end) + '"></label></div>' +
        '<small class="muted sd-times__hint" data-sd-timehint></small>' +
        '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="200" placeholder="Например: забыла отметиться"></label>' +
        '<p class="form-error" role="alert" data-sd-err></p></form>';
      var form = $('#' + formId, m.el);
      form.addEventListener('submit', function (e) { e.preventDefault(); saveBatch(); });
      form.addEventListener('change', function (e) {
        if (e.target.name === 'useSchedule') { useSchedule = e.target.checked; updatePick(); }
        if (touched.hasOwnProperty(e.target.name)) touched[e.target.name] = true;
      });
      form.addEventListener('input', function (e) {
        if (touched.hasOwnProperty(e.target.name)) touched[e.target.name] = true;
        if (e.target.getAttribute('aria-invalid')) Ui.fieldError(e.target, '');
      });
    }

    function drawFoot() {
      var foot = $('.modal__foot', m.el);
      foot.innerHTML = picking
        ? '<button class="btn btn--ghost" type="button" data-sd-cancel>Отмена</button><button class="btn btn--primary" type="submit" form="' + formId + '" data-sd-save></button>'
        : '<button class="btn btn--ghost" type="button" data-close>Закрыть</button>';
      updatePick();
    }

    // Подписи панели и кнопки «Добавить N смен» после каждого выбора дня
    function updatePick() {
      if (!picking) return;
      var dates = pickedDates(), n = dates.length;
      var fromPlan = useSchedule ? dates.filter(function (k) { return byDate[k] && byDate[k].plan.length; }).length : 0;
      var common = n - fromPlan;
      var info = $('[data-sd-info]', m.el), hint = $('[data-sd-timehint]', m.el), save = $('[data-sd-save]', m.el);
      if (info) {
        var any = Object.keys(byDate).some(function (k) { return canPick(byDate[k]); });
        info.textContent = !data ? 'Загружаем дни…'
          : !n ? (any ? 'Нажмите на прошедшие дни без отметок — до сегодняшнего включительно. Выбранные подсветятся.' : 'В этом периоде нет прошедших дней без отметок. Перейдите к соседнему периоду стрелками.')
          : 'Выбрано: ' + n + ' ' + daysWord(n) + (fromPlan && common ? '. ' + fromPlan + ' — по графику, ' + common + ' — по общему времени.' : fromPlan ? ' — время возьмём из графика.' : ' — всем общее время.');
      }
      if (hint) hint.textContent = useSchedule ? 'Это время — для дней без смены в графике.' : 'Это время получат все выбранные дни.';
      if (save && !saving) {
        save.disabled = !n;
        save.innerHTML = icon('plus') + (n ? 'Добавить ' + n + ' ' + shiftsWord(n) : 'Выберите дни');
      }
    }

    function togglePick(date) {
      picked[date] = !picked[date];
      var b = $('.sd-day[data-date="' + date + '"]', m.el);
      if (b) b.setAttribute('aria-pressed', String(!!picked[date]));
      var e = $('[data-sd-err]', m.el);
      if (e) e.textContent = '';
      updatePick();
    }

    function saveBatch() {
      if (saving || !data) return;
      var form = $('#' + formId, m.el), errBox = $('[data-sd-err]', m.el), btn = $('[data-sd-save]', m.el);
      errBox.textContent = '';
      Ui.clearErrors(form);
      var dates = pickedDates();
      if (!dates.length) { errBox.textContent = 'Выберите хотя бы один день'; return; }
      var inT = form.inTime.value, outT = form.outTime.value, note = form.note.value, needCommon = false, entries = [];
      dates.forEach(function (date) {
        var d = byDate[date];
        if (useSchedule && d && d.plan.length) {
          // Две смены в графике — две отметки: промежуток между ними не оплачивается
          d.plan.forEach(function (sh) { entries.push({ staffId: staffId, date: date, inTime: sh.start, outTime: sh.end, note: note }); });
        } else {
          needCommon = true;
          entries.push({ staffId: staffId, date: date, inTime: inT, outTime: outT, note: note });
        }
      });
      if (needCommon && !U.isTime(inT)) { Ui.fieldError(form.inTime, 'Укажите время прихода'); form.inTime.focus(); return; }
      if (needCommon && !U.isTime(outT)) { Ui.fieldError(form.outTime, 'Укажите время ухода'); form.outTime.focus(); return; }
      if (entries.length > MAX_BATCH) { errBox.textContent = 'За один раз — не больше ' + MAX_BATCH + ' смен. Снимите часть дней.'; return; }
      saving = true;
      var saved = data;
      Ui.busy(btn, Api.call('saveEntries', { entries: entries }), 'Сохраняем смены…').then(function (d) {
        saving = false;
        // Смены уже записаны — даже если окно закрыли, пока шло сохранение: обновляем данные,
        // экран под окном (onChange) и сообщаем об успехе. Ответ уже содержит новые отметки — без лишнего запроса
        saved.entries = saved.entries.concat(d && d.entries ? d.entries : []);
        if (opts.onChange) opts.onChange();
        Ui.toast('Добавлено смен: ' + dates.length);
        // Перерисовывать окно — только если оно ещё открыто
        if (!alive(m)) return;
        setPicking(false);
        var b = $('.sd-day[data-date="' + dates[0] + '"]', m.el);
        if (b) b.focus();
      }).catch(function (x) {
        saving = false;
        if (!alive(m)) return;
        errBox.textContent = batchError(x);
        updatePick();
        Ui.refocus($('[data-sd-save]', m.el));
      });
    }

    /* ----- Правки через окно дня ----- */
    function openDay(date) {
      if (!data) return;
      Admin.dayEditor(staffId, date, data, function () {
        // Окно дня правит те же данные на месте — достаточно перерисовать календарь
        if (!alive(m)) return;
        drawMain(false);
        if (opts.onChange) opts.onChange();
      }, {
        onClose: function () {
          if (!alive(m)) return;
          var b = $('.sd-day[data-date="' + date + '"]', m.el);
          Ui.refocus(b);
          later(function () { Ui.refocus(b && b.isConnected ? b : $('.sd-day[data-date="' + date + '"]', m.el)); });
        }
      });
    }

    function go(dir) {
      if (saving) return;
      period = stepPeriod(period, dir, step);
      picked = {};
      var e = $('[data-sd-err]', m.el);
      if (e) e.textContent = '';
      updateNav();
      load();
    }

    m.el.addEventListener('click', function (e) {
      var nav = e.target.closest('[data-sd-p]');
      if (nav) { if (!nav.disabled) go(+nav.getAttribute('data-sd-p')); return; }
      if (e.target.closest('[data-sd-pick]')) { setPicking(!picking); return; }
      if (e.target.closest('[data-sd-cancel]')) { setPicking(false); var t = $('[data-sd-pick]', m.el); if (t) t.focus(); return; }
      if (e.target.closest('[data-sd-retry]')) { load(); return; }
      var day = e.target.closest('.sd-day[data-date]');
      if (!day || saving) return;
      var date = day.getAttribute('data-date');
      // В режиме выбора прошедший день без отметки выбирается; остальные дни открывают окно дня
      if (picking && canPick(byDate[date])) togglePick(date); else openDay(date);
    });
    // Стрелки по календарю: ←/→ — день, ↑/↓ — неделя
    m.el.addEventListener('keydown', function (e) {
      var b = e.target.closest ? e.target.closest('.sd-day[data-date]') : null;
      var delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!b || !delta) return;
      var target = $('.sd-day[data-date="' + U.addDays(b.getAttribute('data-date'), delta) + '"]', m.el);
      if (target) { e.preventDefault(); target.focus(); }
    });

    updateNav();
    load();
    return m;
  }

  /* =========================================================
     Окно дня: график и отметки сотрудника за один день
     ========================================================= */
  // data — ответ range с этим днём. Окно правит data.shifts и data.entries на месте,
  // поэтому открывший его экран после onDone может просто перерисоваться. extra: { onClose }
  function dayEditor(staffId, date, data, onDone, extra) {
    if (!data) return null;
    extra = extra || {};
    var state = Admin.state, tzv = Admin.tz();
    var s = Admin.staffOf(staffId);

    function day() { return SmenaCore.staffDays(s, date, date, data.shifts, data.entries, state.settings, Date.now())[0]; }
    // «Отработал по графику»: день не позже сегодняшнего, отметок нет, и все смены дня уже закончились
    function planState(d) {
      if (!d.plan.length || d.entries.length || date > todayNow()) return '';
      var now = Date.now();
      var ended = d.plan.every(function (sh) { return U.shiftSpan(sh, tzv).end <= now + 5 * 60000; });
      return ended ? 'ready' : 'running';
    }

    function bodyHtml() {
      var d = day(), today = todayNow(), ps = planState(d), now = Date.now();
      var plan = d.plan.map(function (sh) {
        var br = U.num(sh.breakMin);
        return '<div class="adj"><div class="adj__main"><span class="shift-pill" style="--c:' + esc(s.color) + '">' + esc(sh.start + '–' + sh.end) + '</span>' +
          '<span class="muted de-meta">' + (br ? 'перерыв ' + br + ' мин' : 'без перерыва') + (sh.end <= sh.start ? ' · до следующего дня' : '') + (sh.note ? ' · ' + esc(sh.note) : '') + '</span></div>' +
          '<button class="btn btn--sm btn--tap" type="button" data-de-shift="' + esc(sh.id) + '" aria-label="' + esc('Изменить смену ' + sh.start + '–' + sh.end) + '">' + icon('edit') + 'Изменить</button></div>';
      }).join('');
      var entries = d.entries.map(function (e) {
        var stale = !e.outAt && SmenaCore.entryStale(e, d.plan, state.settings, now);
        var out = e.outAt ? Ui.timeOf(e.outAt, tzv) : stale ? '?' : 'идёт';
        var nextDay = e.outAt && U.localDate(U.parseMs(e.outAt), tzv) !== e.date ? ' · до следующего дня' : '';
        return '<div class="adj"><div class="adj__main"><b class="tnum">' + Ui.timeOf(e.inAt, tzv) + ' – ' + out + '</b>' +
          (stale ? '<span class="badge badge--red">не закрыта</span>' : !e.outAt ? '<span class="badge badge--green"><span class="dot dot--live"></span>на смене</span>' : '') +
          '<span class="muted de-meta">' + (e.source === 'worker' ? 'с телефона' : 'вручную') + nextDay + (e.note ? ' · ' + esc(e.note) : '') + '</span></div>' +
          '<button class="btn btn--sm btn--tap" type="button" data-de-entry="' + esc(e.id) + '" aria-label="' + esc('Изменить отметку ' + Ui.timeOf(e.inAt, tzv)) + '">' + icon('edit') + 'Изменить</button></div>';
      }).join('');
      var accounted = d.stale ? 'смена не закрыта' : d.byPlan ? 'по графику' : d.worked ? 'по отметкам' : '—';
      // Фокус при открытии — на самое вероятное действие (Ui.modal ищет [autofocus])
      var auto = d.entries.length ? 'entry' : ps === 'ready' ? 'plan' : date <= today ? 'add' : 'shift';
      var af = function (k) { return auto === k ? ' autofocus' : ''; };
      if (auto === 'entry') entries = entries.replace('data-de-entry=', 'autofocus data-de-entry=');
      if (auto === 'shift' && plan) plan = plan.replace('data-de-shift=', 'autofocus data-de-shift=');
      return '<section class="de-sec" aria-label="По графику"><h3 class="de-h">По графику</h3>' +
        '<div class="adj-list">' + (plan || '<p class="muted de-empty">В графике смены не было</p>') + '</div>' +
        '<div class="row"><button class="btn btn--sm btn--tap" type="button" data-de-shift-add' + (auto === 'shift' && !plan ? ' autofocus' : '') + '>' + icon('plus') + (plan ? 'Ещё смена в графике' : 'Смена в графике') + '</button></div></section>' +
        '<section class="de-sec" aria-label="Отметки"><h3 class="de-h">Отметки</h3>' +
        '<div class="adj-list">' + (entries || '<p class="muted de-empty">Отметок нет</p>') + '</div>' +
        (date <= today
          ? '<div class="row">' + (ps === 'ready' ? '<button class="btn btn--sm btn--accent btn--tap" type="button" data-de-plan' + af('plan') + '>' + icon('check') + 'Отработал по графику</button>' : '') +
            '<button class="btn btn--sm btn--tap" type="button" data-de-add' + af('add') + '>' + icon('plus') + 'Добавить отметку</button></div>' +
            (ps === 'running' ? '<p class="muted de-note">Смена по графику ещё не закончилась — отметьте приход на «Главной» или добавьте отметку вручную.</p>' : '')
          : '<p class="muted de-note">Отметки ставят за прошедшие дни и за сегодня. Смену в графике можно поменять и на будущее.</p>') +
        '</section>' +
        '<div class="money__grid de-total"><div class="money__cell"><span>Часов</span><b>' + Ui.numRu(d.hours, 2) + '</b></div>' +
        '<div class="money__cell"><span>Опоздание</span><b>' + (d.lateMin ? esc(Ui.hm(d.lateMin)) : 'нет') + '</b></div>' +
        '<div class="money__cell"><span>Учтено</span><b>' + esc(accounted) + '</b></div></div>';
    }

    var m = Ui.modal({
      title: s.name,
      sub: esc(Ui.fullDate(date)) + (date === todayNow() ? ' · сегодня' : ''),
      body: '<div class="de-body" data-de-body>' + bodyHtml() + '</div>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Закрыть</button>',
      onClose: extra.onClose
    });
    m.el.querySelector('.modal__box').classList.add('de-box');

    // Перерисовать окно и вернуть фокус: focusSel — кнопка, на которую вернуть, иначе первая кнопка раздела
    function draw(focusSel, fallbackSel) {
      if (!alive(m)) return;
      var box = $('[data-de-body]', m.el);
      box.innerHTML = bodyHtml();
      $$('[autofocus]', box).forEach(function (x) { x.removeAttribute('autofocus'); });
      var target = function () { return (focusSel && $(focusSel, box)) || (fallbackSel && $(fallbackSel, box)) || $('button', box); };
      Ui.refocus(target());
      later(function () { if (alive(m)) Ui.refocus(target()); });
    }
    function changed(focusSel, fallbackSel) {
      draw(focusSel, fallbackSel);
      if (onDone) onDone();
    }
    function entrySaved(entry, deleted) {
      data.entries = data.entries.filter(function (x) { return x.id !== entry.id; });
      // Отметку могли перенести на другой день или другому сотруднику — в этом дне её тогда не будет
      if (!deleted) data.entries.push(entry);
      changed(deleted ? '' : '[data-de-entry="' + entry.id + '"]', '[data-de-add]');
    }

    function workedByPlan(btn) {
      var d = day();
      if (planState(d) !== 'ready') return;
      var list = d.plan, note = 'По графику';
      // Одна смена — обычная отметка; две смены в графике — две отметки одним запросом
      var p = list.length === 1
        ? Api.call('saveEntry', { entry: { staffId: staffId, date: date, inTime: list[0].start, outTime: list[0].end, note: note } }).then(function (r) { return [r.entry]; })
        : Api.call('saveEntries', { entries: list.map(function (sh) { return { staffId: staffId, date: date, inTime: sh.start, outTime: sh.end, note: note }; }) }).then(function (r) { return r.entries || []; });
      Ui.busy(btn, p, 'Сохраняем…').then(function (rows) {
        data.entries = data.entries.concat(rows);
        Ui.toast('Смена засчитана по графику');
        changed(rows[0] ? '[data-de-entry="' + rows[0].id + '"]' : '', '[data-de-add]');
      }).catch(function (x) { Ui.toast(batchError(x), 'error'); Ui.refocus(btn); });
    }

    function shiftEditor(shift) {
      var isNew = !shift, tpl = templates();
      var base = shift || (tpl[0] ? { start: tpl[0].start, end: tpl[0].end, breakMin: tpl[0].breakMin, note: '' } : { start: '09:00', end: '18:00', breakMin: 60, note: '' });
      var brVal = Math.round(U.num(base.breakMin));
      // Перерыв не из списка (например, 20 мин из Google-таблицы) не теряем
      var breaks = BREAKS.indexOf(brVal) >= 0 ? BREAKS : BREAKS.concat([brVal]).sort(function (a, b) { return a - b; });
      var fid = 'shf' + Math.random().toString(36).slice(2, 8);
      var sm = Ui.modal({
        title: isNew ? 'Новая смена в графике' : 'Смена в графике',
        sub: esc(s.name) + ' · ' + esc(Ui.fullDate(date)),
        body: '<form id="' + fid + '" class="form-stack" novalidate>' +
          (tpl.length ? '<div class="field"><span>Шаблон</span><div class="row" style="gap:6px">' + tpl.map(function (t, i) { return '<button class="brush btn--tap" type="button" data-tpl="' + i + '">' + esc(t.name) + ' <small>' + esc(t.start + '–' + t.end) + '</small></button>'; }).join('') + '</div></div>' : '') +
          '<div class="grid3 de-shift-grid"><label class="field"><span>Начало</span><input class="input" type="time" name="start" value="' + esc(base.start) + '" required></label>' +
          '<label class="field"><span>Конец</span><input class="input" type="time" name="end" value="' + esc(base.end) + '" required></label>' +
          '<label class="field"><span>Перерыв</span><select class="input select" name="breakMin">' + breaks.map(function (v) { return '<option value="' + v + '"' + (v === brVal ? ' selected' : '') + '>' + (v ? v + ' мин' : 'нет') + '</option>'; }).join('') + '</select></label></div>' +
          '<p class="muted de-len" data-len></p>' +
          '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="200" value="' + esc(base.note || '') + '" placeholder="Например: подмена за Нурлана"></label>' +
          '<p class="form-error" role="alert" data-sh-err></p></form>',
        foot: (isNew ? '' : '<button class="btn btn--danger" type="button" data-sh-del>' + icon('trash') + 'Удалить</button>') +
          '<span class="spacer"></span><button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="' + fid + '" data-sh-save>Сохранить</button>'
      });
      var form = $('#' + fid, sm.el), errBox = $('[data-sh-err]', sm.el);
      var updateLen = function () {
        var x = { date: date, start: form.start.value, end: form.end.value, breakMin: form.breakMin.value };
        $('[data-len]', sm.el).textContent = U.isTime(x.start) && U.isTime(x.end) ? 'Рабочих часов: ' + Ui.numRu(U.shiftHours(x, tzv), 2) + (x.end <= x.start ? ' · заканчивается на следующий день' : '') : '';
      };
      updateLen();
      form.addEventListener('input', updateLen);
      form.addEventListener('change', updateLen);
      $$('[data-tpl]', sm.el).forEach(function (b) {
        b.addEventListener('click', function () {
          var t = tpl[+b.getAttribute('data-tpl')];
          form.start.value = t.start; form.end.value = t.end;
          var opt = form.breakMin.querySelector('option[value="' + t.breakMin + '"]');
          if (!opt) { opt = document.createElement('option'); opt.value = String(t.breakMin); opt.textContent = t.breakMin + ' мин'; form.breakMin.appendChild(opt); }
          form.breakMin.value = String(t.breakMin);
          updateLen();
        });
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        errBox.textContent = '';
        var input = { id: isNew ? undefined : shift.id, staffId: staffId, date: date, start: form.start.value, end: form.end.value, breakMin: +form.breakMin.value, note: form.note.value };
        if (!U.isTime(input.start) || !U.isTime(input.end)) { errBox.textContent = 'Укажите начало и конец'; return; }
        Ui.busy($('[data-sh-save]', sm.el), Api.call('saveShift', { shift: input }), 'Сохраняем…').then(function (r) {
          data.shifts = data.shifts.filter(function (x) { return x.id !== r.shift.id; }).concat([r.shift]);
          sm.close();
          Ui.toast(isNew ? 'Смена добавлена в график' : 'Смена в графике сохранена');
          changed('[data-de-shift="' + r.shift.id + '"]', '[data-de-shift-add]');
        }).catch(function (x) { errBox.textContent = x.message; Ui.refocus($('[data-sh-save]', sm.el)); });
      });
      var del = $('[data-sh-del]', sm.el);
      if (del) del.addEventListener('click', function () {
        // Удаление не отменить — сначала спрашиваем. В подтверждении фокус встаёт на «Отмена»
        Ui.confirm({
          title: 'Убрать смену из графика?',
          text: s.name + ', ' + Ui.dayMonLong(date) + ': ' + shift.start + '–' + shift.end + '. Отметки за этот день останутся.',
          ok: 'Удалить', danger: true
        }).then(function (yes) { if (yes) removeShift(); });
      });
      function removeShift() {
        errBox.textContent = '';
        Ui.busy(del, Api.call('deleteShift', { id: shift.id }), 'Удаляем…').then(function () {
          data.shifts = data.shifts.filter(function (x) { return x.id !== shift.id; });
          sm.close();
          Ui.toast('Смена убрана из графика');
          changed('', '[data-de-shift-add]');
        }).catch(function (x) { errBox.textContent = x.message; Ui.refocus(del); });
      }
    }

    m.el.addEventListener('click', function (e) {
      var b;
      if ((b = e.target.closest('[data-de-shift]'))) {
        var sh = data.shifts.filter(function (x) { return x.id === b.getAttribute('data-de-shift'); })[0];
        if (sh) shiftEditor(sh);
        return;
      }
      if (e.target.closest('[data-de-shift-add]')) { shiftEditor(null); return; }
      if ((b = e.target.closest('[data-de-entry]'))) {
        var en = data.entries.filter(function (x) { return x.id === b.getAttribute('data-de-entry'); })[0];
        if (en) Admin.entryEditor(en, null, entrySaved);
        return;
      }
      if (e.target.closest('[data-de-add]')) {
        var d = day();
        // Время из графика: приход — начало смены, уход — конец, если смена уже прошла
        var ended = d.plan[0] && U.shiftSpan(d.plan[0], tzv).end <= Date.now();
        Admin.entryEditor(null, { staffId: staffId, date: date, start: d.plan[0] ? d.plan[0].start : '', end: ended ? d.plan[0].end : '' }, entrySaved);
        return;
      }
      if ((b = e.target.closest('[data-de-plan]'))) workedByPlan(b);
    });
    return m;
  }

  Admin.staffDays = staffDays;
  Admin.dayEditor = dayEditor;
})();
