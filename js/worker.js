/* «Смена» — кабинет сотрудника: кнопка смены, график, деньги, отметки. */
var Cabinet = (function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var root, data, month, monthData, tick, busy = false, first = true;
  // Номера запросов: ответ, который пришёл позже более нового действия, отбрасываем
  var ver = 0, monthReq = 0;

  function mount(el, payload) {
    root = el;
    data = payload;
    first = true;
    month = data.today.slice(0, 7);
    render();
    loadMonth();
    clearInterval(tick);
    tick = setInterval(onTick, 1000);
    document.addEventListener('visibilitychange', onVisible);
    root.addEventListener('click', onClick);
  }
  function unmount() {
    clearInterval(tick);
    document.removeEventListener('visibilitychange', onVisible);
    if (root) root.removeEventListener('click', onClick);
  }
  function onVisible() { if (!document.hidden) refresh(); }
  function refresh() {
    if (busy) return;
    var my = ++ver;
    Api.call('me').then(function (d) {
      // Пока шёл запрос, сотрудник мог начать или закончить смену: старые данные не должны затереть свежие
      if (my !== ver || busy) return;
      data = d;
      render();
    }).catch(function () { /* тихо: покажем при следующем действии */ });
  }

  function tz() { return U.num(data.settings.tzOffset); }
  function nowMs() { return Date.now(); }
  function todayPlan() {
    var t = nowMs();
    return data.upcoming.filter(function (s) {
      if (s.date === data.today) return true;
      return s.date === U.addDays(data.today, -1) && U.shiftSpan(s, tz()).end > t;
    });
  }
  function planText(list) {
    return list.map(function (s) { return s.start + '–' + s.end; }).join(', ');
  }

  function render() {
    var s = data.staff, st = data.settings, plan = todayPlan(), open = data.open;
    // id="appMain" — цель ссылки «К содержимому» в приложении (id="main" занят стартовой страницей)
    var html = '<div class="worker" id="appMain" tabindex="-1">' +
      '<header class="w-head">' + Ui.avatar(s, 'lg') +
      '<div><h1 class="sr-only">Мой кабинет</h1><div class="w-head__name">' + esc(s.name) + '</div><div class="w-head__pos">' + esc([s.position, st.businessName].filter(Boolean).join(' · ')) + '</div></div>' +
      '<div class="w-head__actions">' + Ui.themeButton() + '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="logout" aria-label="Выйти">' + icon('logout') + '</button></div></header>';

    if (data.stale) {
      html += '<div class="alert">' + icon('alert') + '<div><b>Смена от ' + Ui.dayMon(data.stale.date) + ' не закрыта</b> (с ' + Ui.timeOf(data.stale.inAt, tz()) + '). Скажите администратору, во сколько вы ушли.</div></div>';
    }

    html += '<section class="card punch-card" aria-label="Отметка смены">' +
      '<div><div class="punch-card__clock" id="wClock">' + U.localTime(nowMs(), tz()) + '</div><div class="punch-card__date">' + esc(Ui.fullDate(data.today)) + '</div></div>' +
      // Графика нет совсем (новый кабинет или учёт только по отметкам) — не пишем «выходной», это неправда
      '<div class="punch-card__plan">' + icon('calendar') + (plan.length ? 'Сегодня по графику <b class="tnum">' + esc(planText(plan)) + '</b>' : data.upcoming.length ? 'Сегодня по графику выходной' : 'Смен в графике пока нет') + '</div>' +
      punchButton(open, plan) +
      '<p class="punch-card__hint" id="punchHint">' + punchHint(open, plan) + '</p>' +
      '</section>';

    html += '<section class="card"><div class="card__head"><h2>Мой график</h2><span class="muted" style="font-size:13px">две недели</span></div><div class="card__body"><ul class="days">' + scheduleList() + '</ul></div></section>';

    if (data.summary) html += moneyCard(data.summary);

    html += '<section class="card" id="marksCard"><div class="card__head"><h2>Мои отметки</h2>' +
      '<div class="month-nav"><button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="month-prev" aria-label="Прошлый месяц">' + icon('left') + '</button><b>' + esc(Ui.monthLabel(month)) + '</b><button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="month-next" aria-label="Следующий месяц"' + (month >= data.today.slice(0, 7) ? ' disabled' : '') + '>' + icon('right') + '</button></div></div>' +
      '<div class="card__body" id="marksBody">' + marksTable() + '</div></section>';

    html += '</div>';
    root.innerHTML = html;
    onTick();
    if (first) {
      first = false;
      Ui.animIn($$('.worker > *', root), { y: 24, stagger: .07, duration: .8 });
      if (window.gsap && !Ui.reduced()) gsap.from('.punch', { scale: .7, duration: 1, ease: 'elastic.out(1, .55)', delay: .15, clearProps: 'transform' });
    }
    if (data.summary) Ui.counter($('#dueNum', root), data.summary.due, function (v) { return Ui.money(v); });
  }

  function punchButton(open, plan) {
    var ring = '';
    if (open) {
      ring = '<svg class="punch__ring" viewBox="0 0 228 228" aria-hidden="true"><circle class="bg" cx="114" cy="114" r="110"/><circle class="fg" id="punchRing" cx="114" cy="114" r="110" stroke-dasharray="691.15" stroke-dashoffset="691.15"/></svg>';
      return '<button class="punch punch--on" type="button" id="punchBtn" data-action="punch" aria-describedby="punchHint">' +
        '<span class="punch__halo" aria-hidden="true"></span>' + ring +
        '<span class="punch__inner"><span class="punch__timer" id="punchTimer">00:00:00</span><span class="punch__label">Закончить смену</span></span></button>';
    }
    return '<button class="punch" type="button" id="punchBtn" data-action="punch" aria-describedby="punchHint">' +
      '<span class="punch__halo" aria-hidden="true"></span>' +
      '<span class="punch__inner">' + icon('play') + '<span>Начать смену</span></span></button>';
  }
  function punchHint(open, plan) {
    var geo = data.settings.geoOn ? icon('pin') + 'Отметка с геолокацией · ' : '';
    if (open) return geo + 'Начали в ' + Ui.timeOf(open.inAt, tz()) + (plan.length ? ' · по графику до ' + plan[plan.length - 1].end : '');
    return geo + (plan.length ? 'Начало по графику в ' + plan[0].start : 'Можно отметиться и без смены в графике');
  }

  function scheduleList() {
    // Ни одной смены впереди: одна строка вместо четырнадцати «выходных»
    if (!data.upcoming.length) return '<li><span class="off">Администратор ещё не поставил вам смены на ближайшие две недели. Отмечаться можно и без графика.</span></li>';
    var out = '';
    for (var i = 0; i < 14; i++) {
      var d = U.addDays(data.today, i);
      var list = data.upcoming.filter(function (s) { return s.date === d; });
      out += '<li class="' + (i === 0 ? 'is-today' : '') + '"><span class="days__day">' + esc(Ui.relDay(d, data.today)) +
        (i < 2 ? ' <small>' + esc(Ui.dayMon(d)) + '</small>' : '') + '</span><span>' +
        (list.length ? list.map(function (s) { return '<span class="shift-pill" style="--c:' + esc(data.staff.color) + '">' + esc(s.start + '–' + s.end) + '</span>'; }).join(' ') : '<span class="off">выходной</span>') +
        '</span></li>';
    }
    return out;
  }

  function moneyCard(r) {
    var cur = data.settings.currency;
    return '<section class="card"><div class="card__head"><h2>Мои деньги</h2><span class="muted" style="font-size:13px">' + esc(Ui.rangeLabel(data.period.from, data.period.to)) + '</span></div>' +
      '<div class="card__body"><div class="muted" style="font-size:13px">К выплате</div><div class="money__big"><span id="dueNum">' + Ui.money(r.due) + '</span><small>' + esc(cur) + '</small></div>' +
      '<div class="money__grid">' +
      cell('Часов', Ui.numRu(r.hours, 1)) + cell('Смен', r.shifts) + cell('Начислено', Ui.money(r.base)) +
      cell('Премии', r.bonus ? '+' + Ui.money(r.bonus) : '0') + cell('Штрафы', r.fine ? '−' + Ui.money(r.fine) : '0') + cell('Выдано', Ui.money(r.paid)) +
      '</div><p class="muted" style="font-size:12.5px;margin-top:12px">' + esc(payExplain(r, cur)) + '</p></div></section>';
  }
  function cell(label, value) { return '<div class="money__cell"><span>' + esc(label) + '</span><b>' + esc(String(value)) + '</b></div>'; }
  function payExplain(r, cur) {
    if (r.payType === 'hour') return 'Ставка ' + Ui.money(r.rate, cur) + ' в час. Сумма растёт с каждой закрытой сменой.';
    if (r.payType === 'shift') return 'Ставка ' + Ui.money(r.rate, cur) + ' за смену.';
    return 'Оклад ' + Ui.money(r.rate, cur) + ' в месяц, считается по отработанным сменам графика.';
  }

  function marksTable() {
    if (!monthData) return '<div class="loading"><span class="spinner"></span></div>';
    var r = monthData.row, t = tz();
    var days = r.days.filter(function (d) { return d.entries.length || (d.worked && d.byPlan); }).reverse();
    if (!days.length) return '<div class="empty"><b>Отметок пока нет</b>Нажмите «Начать смену», когда придёте на работу.</div>';
    var rows = days.map(function (d) {
      var times = d.entries.map(function (e) {
        return Ui.timeOf(e.inAt, t) + '–' + (e.outAt ? Ui.timeOf(e.outAt, t) : (d.stale ? '?' : 'идёт'));
      }).join(', ') || 'по графику';
      var badges = (d.lateMin ? ' <span class="badge badge--amber">+' + Ui.hm(d.lateMin) + '</span>' : '') + (d.stale ? ' <span class="badge badge--red">не закрыта</span>' : '');
      return '<tr><td>' + esc(Ui.dow(d.date) + ', ' + Ui.shortDate(d.date)) + '</td><td>' + esc(times) + badges + '</td><td>' + (d.hours ? Ui.numRu(d.hours, 2) + ' ч' : '—') + '</td></tr>';
    }).join('');
    return '<table class="marks"><thead><tr><th>День</th><th>Время</th><th>Часы</th></tr></thead><tbody>' + rows + '</tbody>' +
      '<tfoot><tr><th>Итого</th><th>' + r.shifts + ' ' + Ui.plural(r.shifts, 'смена', 'смены', 'смен') + (r.lateCount ? ' · опозданий: ' + r.lateCount : '') + '</th><th>' + Ui.numRu(r.hours, 2) + ' ч</th></tr></tfoot></table>';
  }
  function loadMonth() {
    monthData = null;
    var my = ++monthReq;
    var body = $('#marksBody', root);
    if (body) body.innerHTML = marksTable();
    Api.call('myMonth', { month: month }).then(function (d) {
      // Быстро листали месяцы: ответ за уже ушедший месяц не показываем
      if (my !== monthReq) return;
      monthData = d;
      var b = $('#marksBody', root);
      if (b) { b.innerHTML = marksTable(); Ui.animIn($$('tbody tr', b), { y: 8, stagger: .025, duration: .4 }); }
    }).catch(function (e) { if (my === monthReq) Ui.error(e); });
  }

  function onTick() {
    var c = $('#wClock', root);
    if (c) c.textContent = U.localTime(nowMs(), tz());
    if (!data.open) return;
    var start = U.parseMs(data.open.inAt), el = nowMs() - start;
    var timer = $('#punchTimer', root);
    if (timer) timer.textContent = Ui.clock(el);
    var ring = $('#punchRing', root);
    if (ring) {
      var plan = todayPlan(), total = 9 * 3600000;
      if (plan.length) { var sp = U.shiftSpan(plan[plan.length - 1], tz()); total = Math.max(3600000, sp.end - Math.min(start, U.shiftSpan(plan[0], tz()).start)); }
      var p = Math.min(1, el / total);
      ring.setAttribute('stroke-dashoffset', String(691.15 * (1 - p)));
    }
  }

  function getGeo() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(function (p) {
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy });
      }, function () { resolve(null); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
    });
  }

  function punch() {
    if (busy) return;
    var btn = $('#punchBtn', root);
    var go = function (action) {
      busy = true;
      ver++; // фоновый refresh, начатый до отметки, больше не перерисует кабинет
      btn.disabled = true;
      $('#punchHint', root).innerHTML = '<span class="spinner" style="width:14px;height:14px"></span> ' + (data.settings.geoOn ? 'Определяем, где вы…' : 'Отмечаем…');
      var geoP = data.settings.geoOn ? getGeo() : Promise.resolve(null);
      return geoP.then(function (geo) { return Api.call(action, geo ? { geo: geo } : {}); }).then(function (d) {
        var wasOpen = !!data.open;
        data = d;
        render();
        Ui.pop($('#punchBtn', root));
        Ui.toast(wasOpen ? 'Смена закрыта. Хорошего отдыха!' : 'Смена началась в ' + Ui.timeOf(d.open.inAt, tz()));
        loadMonth();
      }).catch(function (e) {
        Ui.error(e);
        $('#punchHint', root).innerHTML = punchHint(data.open, todayPlan());
        Ui.shake($('#punchBtn', root));
      }).finally(function () {
        busy = false;
        var b = $('#punchBtn', root);
        if (b) b.disabled = false;
      });
    };
    if (!data.open) return go('clockIn');
    var worked = nowMs() - U.parseMs(data.open.inAt);
    Ui.confirm({ title: 'Закончить смену?', text: 'Вы на смене ' + Ui.hm(worked / 60000) + '.', ok: 'Закончить' }).then(function (yes) { if (yes) go('clockOut'); });
  }

  function onClick(e) {
    var a = e.target.closest('[data-action]');
    if (!a) return;
    var act = a.getAttribute('data-action');
    if (act === 'punch') punch();
    if (act === 'theme') Ui.toggleTheme();
    if (act === 'logout') {
      Ui.confirm({ title: 'Выйти из кабинета?', text: 'Чтобы войти снова, понадобится ваш код из 6 цифр.', ok: 'Выйти' }).then(function (yes) { if (yes) App.logout(); });
    }
    if (act === 'month-prev' || act === 'month-next') {
      var p = month.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + (act === 'month-next' ? 1 : -1), 1));
      month = d.getUTCFullYear() + '-' + U.pad(d.getUTCMonth() + 1);
      var nav = a.closest('.month-nav');
      nav.querySelector('b').textContent = Ui.monthLabel(month);
      nav.querySelector('[data-action="month-next"]').disabled = month >= data.today.slice(0, 7);
      loadMonth();
    }
  }

  return { mount: mount, unmount: unmount };
})();
