/* «Смена» — админка: каркас, главная, сотрудники, настройки. Экраны графика, табеля и зарплаты — в admin-*.js */
var Admin = (function () {
  'use strict';
  var U = SmenaCore.util, esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var root, main, tick;
  var views = {};
  // mode: 'cloud' | 'google' | 'demo' — от него зависят тексты, «Настройки» и выгрузки
  var state = { settings: null, staff: [], today: '', demo: true, canExport: false, view: 'home', mode: 'cloud', openAddStaff: false };

  var NAV = [
    { id: 'home', title: 'Главная', icon: 'home' },
    { id: 'schedule', title: 'График', icon: 'calendar' },
    { id: 'timesheet', title: 'Табель', icon: 'clock' },
    { id: 'payroll', title: 'Зарплата', icon: 'wallet' },
    { id: 'staff', title: 'Сотрудники', icon: 'users' },
    { id: 'settings', title: 'Настройки', icon: 'settings' }
  ];

  function register(id, view) { views[id] = view; }

  function mount(el) {
    root = el;
    root.innerHTML = '<div class="loading" style="min-height:100svh"><span class="spinner"></span>' + (Api.mode() === 'google' ? 'Загружаем таблицу…' : 'Открываем кабинет…') + '</div>';
    Api.call('adminInit').then(function (d) {
      state.settings = d.settings;
      state.staff = d.staff;
      state.today = d.today;
      state.demo = d.demo;
      state.canExport = d.canExport;
      state.adminLogin = d.adminLogin;
      state.mode = Api.mode();
      shell();
      var fromHash = (location.hash.match(/^#\/(\w+)/) || [])[1];
      go(views[fromHash] ? fromHash : 'home', true);
      window.addEventListener('hashchange', onHash);
      clearInterval(tick);
      tick = setInterval(function () { var v = views[state.view]; if (v && v.tick) v.tick(); }, 1000);
    }).catch(function (e) {
      root.innerHTML = '<div class="empty" style="padding-top:20vh"><b>' + (Api.mode() === 'google' ? 'Не удалось открыть таблицу' : 'Не удалось открыть кабинет') + '</b>' + esc(e.message) + '<div class="row" style="justify-content:center;margin-top:16px"><button class="btn" type="button" onclick="location.reload()">Обновить</button><button class="btn btn--ghost" type="button" onclick="App.logout()">Выйти</button></div></div>';
    });
  }
  function unmount() { clearInterval(tick); window.removeEventListener('hashchange', onHash); }
  function onHash() {
    var id = (location.hash.match(/^#\/(\w+)/) || [])[1];
    if (id && views[id] && id !== state.view) go(id, true);
  }

  function shell() {
    var navLinks = function (cls) {
      return NAV.map(function (n) {
        return '<a href="#/' + n.id + '" data-nav="' + n.id + '">' + icon(n.icon) + '<span>' + n.title + '</span></a>';
      }).join('');
    };
    var modeBox = state.mode === 'demo'
      ? '<div class="mode"><span class="badge badge--amber">Демо</span><div><b>Данные в браузере</b><small>Демо-кофейня для пробы</small></div></div>'
      : state.mode === 'google'
        ? '<div class="mode"><span class="badge badge--green"><span class="dot"></span></span><div><b>Google-таблица</b><small>Данные у вас в Google</small></div></div>'
        : '<div class="mode"><span class="badge badge--green">' + icon('cloud', 'ico--xs') + '</span><div><b>Облако «Смены»</b><small>Код компании <span class="tnum">' + esc(Api.bizLabel()) + '</span></small></div></div>';
    root.innerHTML =
      '<div class="admin">' +
      '<aside class="side" aria-label="Меню">' +
      '<div class="side__brand"><span class="logo"><span class="logo__mark" style="background:#15171c">' + Ui.LOGO + '</span><span>Смена</span></span><div class="side__biz" id="sideBiz">' + esc(state.settings.businessName) + '</div></div>' +
      '<nav class="nav">' + navLinks() + '</nav>' +
      '<div class="side__foot">' + modeBox +
      '<button class="btn btn--sm" type="button" data-action="staff-link">' + icon('qr') + 'Ссылка для сотрудников</button>' +
      '<div class="row" style="justify-content:space-between">' + Ui.themeButton() + '<button class="btn btn--ghost btn--sm" type="button" data-action="logout">' + icon('logout') + 'Выйти</button></div>' +
      '</div></aside>' +
      '<header class="mtop"><span class="logo"><span class="logo__mark" style="background:#15171c">' + Ui.LOGO + '</span><span id="mBiz" style="font-size:15px;max-width:52vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(state.settings.businessName) + '</span></span>' +
      '<div class="row" style="gap:2px">' + Ui.themeButton() + '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="staff-link" aria-label="Ссылка для сотрудников">' + icon('qr') + '</button><button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="logout" aria-label="Выйти">' + icon('logout') + '</button></div></header>' +
      // id="main" занят <main> стартовой страницы — у админки свой якорь для ссылки «К содержимому»
      '<main class="main" id="appMain" tabindex="-1"></main>' +
      '<nav class="bnav" aria-label="Разделы">' + navLinks() + '</nav>' +
      '</div>';
    main = $('#appMain', root);
    root.addEventListener('click', onShellClick);
  }

  function onShellClick(e) {
    var nav = e.target.closest('[data-nav]');
    if (nav) { e.preventDefault(); go(nav.getAttribute('data-nav')); return; }
    var a = e.target.closest('[data-action]');
    if (!a) return;
    var act = a.getAttribute('data-action');
    if (act === 'logout') Ui.confirm({ title: 'Выйти из админки?', ok: 'Выйти' }).then(function (y) { if (y) App.logout(); });
    if (act === 'theme') Ui.toggleTheme();
    if (act === 'staff-link') staffLinkModal();
  }

  function go(id, fromHash) {
    var prev = views[state.view];
    if (prev && prev.leave) prev.leave();
    state.view = id;
    $$('[data-nav]', root).forEach(function (a) {
      if (a.getAttribute('data-nav') === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (!fromHash) { try { history.replaceState(null, '', '#/' + id); } catch (e) { /* file:// */ } }
    var title = NAV.filter(function (n) { return n.id === id; })[0].title;
    document.title = title + ' — ' + state.settings.businessName + ' · Смена';
    main.innerHTML = '';
    views[id].render(main, state);
    window.scrollTo(0, 0);
    if (window.gsap && !Ui.reduced()) gsap.from(main, { y: 14, autoAlpha: 0, duration: .5, ease: 'expo.out', clearProps: 'transform,opacity,visibility' });
  }

  /* ---------- Общие куски для экранов ---------- */
  function staffById(id) { return state.staff.filter(function (s) { return s.id === id; })[0]; }
  // Сотрудник для вывода: если его нет в state.staff (например, добавили с другого устройства) — заглушка с именем из записи
  function staffOf(id, fallbackName) {
    return staffById(id) || { id: id, name: fallbackName || 'Сотрудник', color: '#999', position: '' };
  }
  // Дата «ГГГГ-ММ-ДД» → «ДД.ММ.ГГГГ»
  function dmy(date) { return U.isDate(date) ? date.split('-').reverse().join('.') : ''; }
  function activeStaff() {
    return state.staff.filter(function (s) { return s.active === '1'; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
  }
  function tz() { return U.num(state.settings.tzOffset); }
  function cur() { return state.settings.currency; }
  function who(s, sub) {
    s = s || staffOf('');
    return '<div class="who">' + Ui.avatar(s, 'sm') + '<div style="min-width:0"><div class="who__name">' + esc(s.name) + '</div>' + (sub !== false ? '<div class="who__sub">' + esc(sub || s.position || Ui.PAY_NAMES[s.payType]) + '</div>' : '') + '</div></div>';
  }
  function head(title, sub, tools) {
    return '<div class="page-head"><div><h1>' + esc(title) + '</h1>' + (sub ? '<p>' + sub + '</p>' : '') + '</div><div class="toolbar">' + (tools || '') + '</div></div>';
  }
  function upsert(list, row) {
    var i = list.findIndex(function (x) { return x.id === row.id; });
    if (i >= 0) list[i] = row; else list.push(row);
  }

  /* ---------- Команды ---------- */
  // Фильтр по команде общий для «Сотрудников», «Графика», «Табеля» и «Зарплаты»: '' — все, '_none' — без команды
  var TEAM_KEY = 'smena.teamFilter';
  // Старый сервер или старый Code.gs не знают про команды — teamsList в настройках нет
  function teamsSupported() { return !!(state.settings && state.settings.teamsList); }
  function teams() { return (state.settings && state.settings.teamsList) || []; }
  function teamById(id) { return id ? teams().filter(function (t) { return t.id === id; })[0] || null : null; }
  function teamOf(s) { return s ? teamById(s.teamId) : null; }
  // Значение держим в памяти, localStorage — только копия между заходами (в приватном режиме его может не быть)
  var teamFilterValue = null;
  function teamFilter() {
    var v = teamFilterValue;
    if (v === null) { try { v = localStorage.getItem(TEAM_KEY) || ''; } catch (e) { v = ''; } }
    if (!teams().length || (v !== '_none' && !teamById(v))) v = '';
    return v;
  }
  function setTeamFilter(v) {
    teamFilterValue = v || '';
    try { localStorage.setItem(TEAM_KEY, teamFilterValue); } catch (e) { /* приватный режим */ }
  }
  // Сотрудник (или его id) проходит фильтр по команде
  function inTeam(s) {
    var f = teamFilter();
    if (!f) return true;
    var t = teamOf(typeof s === 'string' ? staffById(s) : s);
    return f === '_none' ? !t : !!t && t.id === f;
  }
  function teamFilterName() { var f = teamFilter(); return f === '_none' ? 'Без команды' : f ? teamById(f).name : ''; }
  function teamSelect() {
    if (!teams().length) return '';
    var f = teamFilter();
    return '<select class="input select team-select" data-team-filter aria-label="Команда">' +
      '<option value="">Все команды</option>' +
      teams().map(function (t) { return '<option value="' + esc(t.id) + '"' + (f === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>'; }).join('') +
      '<option value="_none"' + (f === '_none' ? ' selected' : '') + '>Без команды</option></select>';
  }
  function bindTeamSelect(scope, onChange) {
    var sel = $('[data-team-filter]', scope);
    if (sel) sel.addEventListener('change', function () { setTeamFilter(sel.value); onChange(); });
  }
  function teamBadge(s) {
    var t = teamOf(s);
    return t ? '<span class="team-badge" style="--c:' + esc(t.color) + '">' + esc(t.name) + '</span>' : '';
  }
  // Сотрудники по командам в порядке списка команд, в конце — без команды. Пустые группы пропускаем
  function groupByTeam(list) {
    var groups = teams().map(function (t) { return { team: t, staff: [] }; }), none = { team: null, staff: [] };
    list.forEach(function (s) {
      var t = teamOf(s), g = t ? groups.filter(function (x) { return x.team.id === t.id; })[0] : none;
      g.staff.push(s);
    });
    return groups.concat([none]).filter(function (g) { return g.staff.length; });
  }
  // После saveTeam / deleteTeam: свежие настройки и сотрудники
  function applyTeams(d) {
    state.settings = d.settings;
    d.staff.forEach(function (s) { upsert(state.staff, s); });
  }

  /* ---------- Код компании (облако) ---------- */
  // Крупный код компании с кнопкой «Скопировать»: его вводят сотрудники без ссылки
  function bizCodeRow() {
    return '<div class="bizcode"><div><span class="bizcode__label">Код компании</span><b class="bizcode__value tnum">' + esc(Api.bizLabel()) + '</b></div>' +
      '<button class="btn btn--sm" type="button" data-copy-biz aria-label="Скопировать код компании">' + icon('copy') + 'Скопировать</button></div>';
  }
  function bindBizCopy(el) {
    var b = el.querySelector('[data-copy-biz]');
    if (b) b.addEventListener('click', function () { Ui.copy(Api.bizLabel()); });
  }

  /* ---------- Ссылка и QR для сотрудников ---------- */
  function staffLinkModal() {
    var link = Api.workerLink();
    var mode = Api.mode();
    var subs = {
      demo: 'В демо ссылка откроет только сайт — у каждого будет своя демо-кофейня. Создайте свой кабинет, чтобы все работали с общими данными.',
      google: 'Сотрудник открывает ссылку один раз — телефон запоминает вашу таблицу. Дальше вход по своему коду.',
      cloud: 'Сотрудник открывает ссылку один раз — телефон запоминает вашу компанию. Дальше вход по своему коду из 6 цифр.'
    };
    Ui.modal({
      title: 'Ссылка для сотрудников',
      sub: subs[mode] || subs.cloud,
      body: (mode === 'cloud' && Api.biz() ? bizCodeRow() : '') +
        '<div class="qr">' + Ui.qrSvg(link) + '</div>' +
        '<div class="copy-field"><input class="input" readonly value="' + esc(link) + '" aria-label="Ссылка"><button class="btn btn--primary" type="button" data-copy>' + icon('copy') + 'Копировать</button></div>' +
        '<div class="row"><a class="btn btn--sm" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent('Ссылка для отметки смен и графика: ' + link) + '">WhatsApp</a>' +
        '<a class="btn btn--sm" target="_blank" rel="noopener" href="https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent('Ссылка для отметки смен и графика') + '">Telegram</a>' +
        '<button class="btn btn--sm" type="button" data-print-qr>' + icon('print') + 'Распечатать QR на стену</button></div>',
      onOpen: function (el) {
        el.querySelector('[data-copy]').addEventListener('click', function () { Ui.copy(link); });
        bindBizCopy(el);
        el.querySelector('[data-print-qr]').addEventListener('click', function () {
          var w = window.open('', '_blank');
          if (!w) return Ui.toast('Разрешите всплывающие окна для печати', 'error');
          var bizLine = mode === 'cloud' && Api.biz() ? '<p style="font-size:16px">Код компании: <b style="letter-spacing:.08em">' + esc(Api.bizLabel()) + '</b></p>' : '';
          w.document.write('<!doctype html><meta charset="utf-8"><title>QR — ' + esc(state.settings.businessName) + '</title><style>body{font-family:system-ui,sans-serif;text-align:center;padding:40px}svg{width:340px;height:340px;margin:0 auto}h1{font-size:34px;margin:0 0 6px}p{font-size:18px;color:#444}</style><h1>' + esc(state.settings.businessName) + '</h1><p>Наведите камеру, откройте ссылку и войдите по своему коду</p>' + Ui.qrSvg(link) + bizLine + '<p style="font-size:13px;word-break:break-all">' + esc(link) + '</p><script>setTimeout(function(){print()},300)<\/script>');
          w.document.close();
        });
      }
    });
  }

  /* =========================================================
     Главная
     ========================================================= */
  register('home', (function () {
    var el, data;
    // Кнопки, на которые возвращаем фокус после перерисовки: data-атрибут и карточка, где кнопка стоит
    var FOCUS_ATTRS = ['data-staff-days', 'data-finish', 'data-arrive', 'data-fix-entry'];
    function render(container) {
      el = container;
      el.innerHTML = head('Сегодня', esc(Ui.fullDate(state.today)) + ' · <span class="tnum" id="homeClock"></span>', '<button class="btn btn--sm" type="button" data-home-refresh>' + icon('refresh') + 'Обновить</button>') + '<div id="homeBody"><div class="loading"><span class="spinner"></span></div></div>';
      el.querySelector('[data-home-refresh]').addEventListener('click', function () { load(); });
      load();
    }
    // Промис выполняется, когда главная перерисована (или показана ошибка) — после него можно ставить фокус
    function load() {
      return Api.call('dashboard').then(function (d) { data = d; draw(); }).catch(Ui.error);
    }
    // Кнопка в карточке: card — значение data-home-card (пусто — в любой карточке)
    function findButton(attr, value, card) {
      var scope = card ? $('[data-home-card="' + card + '"]', el) : el;
      if (!scope) return null;
      return $$('[' + attr + ']', scope).filter(function (x) { return x.getAttribute(attr) === value; })[0] || null;
    }
    // Чем была кнопка с фокусом — чтобы после перерисовки найти такую же
    function focusKey(a) {
      for (var i = 0; i < FOCUS_ATTRS.length; i++) {
        if (a.hasAttribute(FOCUS_ATTRS[i])) {
          var card = a.closest('[data-home-card]');
          return { attr: FOCUS_ATTRS[i], value: a.getAttribute(FOCUS_ATTRS[i]), card: card ? card.getAttribute('data-home-card') : '' };
        }
      }
      return null;
    }
    // Кнопка с именем сотрудника: сначала в нужной карточке, потом в любой
    function personIn(card, staffId) {
      return (card && findButton('data-staff-days', staffId, card)) || findButton('data-staff-days', staffId, '');
    }
    // Фокус на кнопку новой разметки, если он «выпал» на body (кнопку убрала перерисовка, окно закрылось).
    // Карточки появляются анимацией, а скрытая кнопка фокус не принимает; окно в конце закрытия
    // возвращает фокус на свою кнопку — поэтому повторяем, кнопку каждый раз ищем заново.
    // Фокус, который пользователь уже поставил сам (или открытое окно), не трогаем
    function refocusSoon(getTarget) {
      [0, 320, 800].forEach(function (ms) {
        setTimeout(function () { Ui.refocus(getTarget()); }, ms);
      });
    }
    function draw() {
      var b = $('#homeBody', el);
      if (!b) return;
      // Кнопка с фокусом пропадёт вместе со старой разметкой — запомним её и вернём фокус на такую же
      var a = document.activeElement, keep = a && a !== b && b.contains(a) ? focusKey(a) : null;
      var t = Date.now();
      var came = data.plan.filter(function (p) { return p.status === 'working' || p.status === 'done'; }).length;
      var lateNow = data.plan.filter(function (p) { return p.status === 'late'; });
      var html = onboardCard() + '<div class="kpis">' +
        kpi('На смене сейчас', '<span id="kOn">' + data.onShift.length + '</span>', data.onShift.length ? Ui.plural(data.onShift.length, 'человек', 'человека', 'человек') : 'никого', 'users', 'kpi--accent') +
        kpi('По графику сегодня', data.plan.length, 'пришли ' + came + ' из ' + data.plan.length, 'calendar') +
        kpi('Часов за период', '<span id="kHours">' + Ui.numRu(data.totals.hours, 1) + '</span>', esc(Ui.rangeLabel(data.period.from, data.period.to)), 'clock') +
        kpi('К выплате', '<span id="kDue">' + Ui.money(data.totals.due) + '</span>', 'начислено ' + esc(Ui.money(data.totals.total, cur())), 'wallet') +
        '</div>';
      var alerts = '';
      data.stale.forEach(function (s) {
        var p = staffOf(s.staffId, s.entry.staffName);
        alerts += '<div class="alert alert--red">' + icon('alert') + '<div style="flex:1"><b>' + esc(p.name) + '</b>: смена от ' + Ui.dayMon(s.entry.date) + ' не закрыта (приход в ' + Ui.timeOf(s.entry.inAt, tz()) + '). Часы не считаются, пока вы не укажете уход.</div><button class="btn btn--sm" type="button" data-fix-entry="' + esc(s.entry.id) + '">Указать уход</button></div>';
      });
      lateNow.forEach(function (p) {
        var s = staffOf(p.staffId, p.shift.staffName);
        alerts += '<div class="alert">' + icon('clock') + '<div style="flex:1"><b>' + esc(s.name) + '</b> опаздывает: смена с ' + esc(p.shift.start) + ', уже ' + Ui.hm((t - p.startMs) / 60000) + '.' + (s.phone ? ' <a href="tel:' + esc(s.phone.replace(/\s/g, '')) + '">Позвонить</a>' : '') + '</div>' +
          '<button class="btn btn--sm btn--tap" type="button" data-arrive="' + esc(p.shift.id) + '">' + icon('play') + 'Отметить приход</button></div>';
      });
      html += alerts ? '<div style="display:grid;gap:8px;margin-bottom:14px" data-home-card="alerts">' + alerts + '</div>' : '';
      html += '<div class="dash"><div>' + timelineCard() + '</div><div>' + onShiftCard() + planCard() + '</div></div>';
      b.innerHTML = html;
      if (keep) {
        var same = function () { return (keep.card && findButton(keep.attr, keep.value, keep.card)) || findButton(keep.attr, keep.value, ''); };
        Ui.refocus(same());
        refocusSoon(same);
      }
      var onb = $('[data-onboard-add]', b);
      if (onb) onb.addEventListener('click', function () { state.openAddStaff = true; go('staff'); });
      Ui.animIn($$('.onboard, .onboard__steps li', b), { y: 14, stagger: .07 });
      Ui.animIn($$('.kpi', b), { y: 18, stagger: .06 });
      Ui.animIn($$('.dash .card', b), { y: 22, stagger: .08, delay: .1 });
      Ui.counter($('#kDue', b), data.totals.due, function (v) { return Ui.money(v); });
      b.querySelectorAll('[data-fix-entry]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var s = data.stale.filter(function (x) { return x.entry.id === btn.getAttribute('data-fix-entry'); })[0];
          Admin.entryEditor(s.entry, null, function () { load(); });
        });
      });
      // Имя открывает окно «Смены сотрудника» за текущий расчётный период
      b.querySelectorAll('[data-staff-days]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-staff-days');
          // Один человек бывает в двух карточках («Сейчас на смене» и «По графику») — запоминаем, из какой открыли
          var from = btn.closest('[data-home-card]'), card = from ? from.getAttribute('data-home-card') : '';
          Admin.staffDays(id, {
            onChange: load,
            // Главная перезагружается после каждой правки — кнопки с именем уже новые, фокус ставим на такую же
            // в той же карточке. Если перезагрузка ещё идёт, фокус перенесёт draw()
            onClose: function () { refocusSoon(function () { return personIn(card, id); }); }
          });
        });
      });
      // Быстрые действия за сотрудника: пришёл без телефона, телефон сел к концу смены
      b.querySelectorAll('[data-arrive]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var p = data.plan.filter(function (x) { return x.shift.id === btn.getAttribute('data-arrive'); })[0];
          if (p) arriveModal(p);
        });
      });
      b.querySelectorAll('[data-finish]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var o = data.onShift.filter(function (x) { return x.entry.id === btn.getAttribute('data-finish'); })[0];
          if (o) finishModal(o);
        });
      });
      // Пустой кабинет (смен сегодня нет) — полосок нет, GSAP не должен ругаться в консоль
      var bars = $$('.tl-plan, .tl-fact', b);
      if (bars.length && window.gsap && !Ui.reduced()) gsap.from(bars, { scaleX: 0, transformOrigin: 'left center', duration: .8, ease: 'expo.out', stagger: .02, delay: .2, clearProps: 'transform' });
      tickHome();
    }
    // Новый кабинет без сотрудников: подсказка, с чего начать
    function onboardCard() {
      if (activeStaff().length) return '';
      return '<section class="card onboard" aria-labelledby="onbTitle"><div class="onboard__text"><h2 id="onbTitle">Добавьте первого сотрудника</h2>' +
        '<p>Три шага — и смена работает: добавьте команду, нарисуйте график кистью и отправьте сотрудникам ссылку для входа.</p></div>' +
        '<ol class="onboard__steps"><li class="is-now"><b>1</b>Сотрудники</li><li><b>2</b>График</li><li><b>3</b>Ссылка для входа</li></ol>' +
        '<div class="row"><button class="btn btn--accent" type="button" data-onboard-add>' + icon('plus') + 'Добавить сотрудника</button>' +
        '<button class="btn" type="button" data-action="staff-link">' + icon('qr') + 'Ссылка для сотрудников</button></div></section>';
    }
    function kpi(label, value, sub, ic, cls) {
      return '<div class="card kpi ' + (cls || '') + '"><span>' + icon(ic) + esc(label) + '</span><b>' + value + '</b><small>' + sub + '</small></div>';
    }
    function timelineCard() {
      var t = Date.now(), tzv = tz(), today = data.today;
      var dayStart = U.toUtcMs(today, '00:00', tzv);
      var rows = {};
      data.plan.forEach(function (p) {
        rows[p.staffId] = rows[p.staffId] || { plan: [], fact: [] };
        rows[p.staffId].plan.push([p.startMs, p.endMs]);
      });
      data.entries.forEach(function (e) {
        rows[e.staffId] = rows[e.staffId] || { plan: [], fact: [] };
        var a = U.parseMs(e.inAt), z = e.outAt ? U.parseMs(e.outAt) : t;
        rows[e.staffId].fact.push([a, z, !e.outAt]);
      });
      var ids = Object.keys(rows).filter(function (id) { return staffById(id); });
      if (!ids.length) return '<section class="card"><div class="card__head"><h2>План и факт</h2></div><div class="card__body"><div class="empty"><b>Сегодня смен нет</b>Добавьте их в разделе «График».</div></div></section>';
      var minH = 24, maxH = 0;
      ids.forEach(function (id) {
        rows[id].plan.concat(rows[id].fact).forEach(function (r) {
          minH = Math.min(minH, Math.floor((r[0] - dayStart) / 3600000));
          maxH = Math.max(maxH, Math.ceil((r[1] - dayStart) / 3600000));
        });
      });
      var nowH = (t - dayStart) / 3600000;
      minH = Math.max(0, Math.min(minH, Math.floor(nowH) - 1));
      maxH = Math.min(30, Math.max(maxH, Math.ceil(nowH) + 1, minH + 6));
      var span = maxH - minH;
      var pos = function (ms) { return Math.max(0, Math.min(100, ((ms - dayStart) / 3600000 - minH) / span * 100)); };
      var ticks = '';
      var step = span > 14 ? 3 : 2;
      for (var h = Math.ceil(minH / step) * step; h <= maxH; h += step) ticks += '<span style="left:' + ((h - minH) / span * 100) + '%">' + U.pad(h % 24) + ':00</span>';
      ids.sort(function (a, b) { return (rows[a].plan[0] || rows[a].fact[0])[0] - (rows[b].plan[0] || rows[b].fact[0])[0]; });
      var body = ids.map(function (id) {
        var s = staffById(id);
        var bars = rows[id].plan.map(function (r) { return '<span class="tl-plan" style="left:' + pos(r[0]) + '%;width:' + (pos(r[1]) - pos(r[0])) + '%"></span>'; }).join('') +
          rows[id].fact.map(function (r) { return '<span class="tl-fact' + (r[2] ? ' is-open' : '') + '" style="left:' + pos(r[0]) + '%;width:' + Math.max(.6, pos(r[1]) - pos(r[0])) + '%"></span>'; }).join('');
        var nowLine = nowH >= minH && nowH <= maxH ? '<span class="tl-now" data-time="' + U.localTime(t, tzv) + '" style="left:' + pos(t) + '%"></span>' : '';
        return '<div class="timeline__row"><div class="timeline__name"><i style="--c:' + esc(s.color) + '"></i>' + esc(s.name.split(' ')[0]) + '</div><div class="timeline__track" style="--c:' + esc(s.color) + ';--hours:' + span + '">' + bars + (id === ids[0] ? nowLine : nowLine.replace('data-time', 'data-x')) + '</div></div>';
      }).join('');
      return '<section class="card"><div class="card__head"><h2>План и факт сегодня</h2></div><div class="card__body"><div class="timeline">' +
        '<div class="timeline__scale"><span></span><div class="timeline__ticks">' + ticks + '</div></div>' + body + '</div>' +
        '<div class="timeline__legend"><span><i class="lg-plan"></i>по графику</span><span><i class="lg-fact"></i>отметился</span></div></div></section>';
    }
    // Имя и подпись в списках главной — одна кнопка: открывает окно «Смены сотрудника»
    // Значки строки (статус, опоздание, время на смене) — одной группой: на узком экране она целиком
    // уходит на вторую строку справа, а имя и время смены остаются читаемыми
    function tags(html) { return '<span class="people__tags">' + html + '</span>'; }
    // Без aria-label: диктор читает «Смены: имя» и подпись (время смены, «вне графика»), а не одно имя
    function personButton(s, subHtml) {
      return '<button class="people__main people__btn" type="button" data-staff-days="' + esc(s.id) + '"><span class="people__name"><span class="sr-only">Смены: </span>' + esc(s.name) + '</span><span class="people__sub">' + subHtml + '</span></button>';
    }
    function onShiftCard() {
      var list = data.onShift.map(function (o) {
        var s = staffOf(o.staffId, o.entry.staffName);
        return '<li class="has-act">' + Ui.avatar(s, 'sm') + personButton(s, 'с ' + Ui.timeOf(o.entry.inAt, tz()) + (o.entry.inGeo ? ' · ' + icon('pin', 'ico--xs') : '')) + tags('<span class="badge badge--green tnum" data-since="' + esc(o.entry.inAt) + '"><span class="dot dot--live"></span>' + Ui.clock(Date.now() - U.parseMs(o.entry.inAt)).slice(0, 5) + '</span>') +
          '<span class="people__act"><button class="btn btn--sm btn--tap" type="button" data-finish="' + esc(o.entry.id) + '" aria-label="' + esc('Закончить смену: ' + s.name) + '">' + icon('stop') + 'Закончить смену</button></span></li>';
      }).join('');
      return '<section class="card" data-home-card="onshift"><div class="card__head"><h2>Сейчас на смене</h2></div><div class="card__body">' + (list ? '<ul class="people">' + list + '</ul>' : '<div class="empty" style="padding:18px"><b>Пока никого</b>Сотрудники отмечаются со своих телефонов.</div>') + '</div></section>';
    }
    function planCard() {
      var labels = { working: ['На смене', 'green'], done: ['Смена закрыта', 'blue'], soon: ['Скоро', ''], late: ['Опаздывает', 'red'], absent: ['Пропуск', 'red'] };
      var list = data.plan.map(function (p) {
        var s = staffOf(p.staffId, p.shift.staffName), l = labels[p.status] || ['—', ''];
        var late = p.lateMin ? ' <span class="badge badge--amber">+' + Ui.hm(p.lateMin) + '</span>' : '';
        // Опаздывает или так и не пришёл — приход можно отметить за него
        var act = p.status === 'late' || p.status === 'absent'
          ? '<span class="people__act"><button class="btn btn--sm btn--tap" type="button" data-arrive="' + esc(p.shift.id) + '" aria-label="' + esc('Отметить приход: ' + s.name) + '">' + icon('play') + 'Отметить приход</button></span>' : '';
        return '<li' + (act ? ' class="has-act"' : '') + '>' + Ui.avatar(s, 'sm') + personButton(s, esc(p.shift.start) + '–' + esc(p.shift.end)) + tags(late + '<span class="badge ' + (l[1] ? 'badge--' + l[1] : '') + '">' + l[0] + '</span>') + act + '</li>';
      }).join('');
      var extra = data.unplanned.map(function (e) {
        var s = staffOf(e.staffId, e.staffName);
        return '<li>' + Ui.avatar(s, 'sm') + personButton(s, 'вне графика, с ' + Ui.timeOf(e.inAt, tz())) + tags('<span class="badge badge--blue">Подмена</span>') + '</li>';
      }).join('');
      return '<section class="card" data-home-card="plan"><div class="card__head"><h2>По графику сегодня</h2><a class="btn btn--ghost btn--sm" href="#/schedule" data-nav="schedule">График</a></div><div class="card__body">' + (list || extra ? '<ul class="people">' + list + extra + '</ul>' : '<div class="empty" style="padding:18px"><b>Смен на сегодня нет</b></div>') + '</div></section>';
    }
    // Понятный текст, если сервер или скрипт таблицы ещё не знают нового действия
    function quickError(x) {
      var msg = x && x.message ? String(x.message) : String(x);
      if (msg !== 'Неизвестное действие') return msg;
      return Api.mode() === 'google'
        ? 'Скрипт вашей Google-таблицы устарел: обновите Code.gs (README, раздел «Своя Google-таблица»). Пока отметку можно поправить в «Табеле».'
        : 'Сервер ещё не обновился. Попробуйте позже или поправьте отметку в «Табеле».';
    }
    // Окно со временем для быстрого действия: по умолчанию — сейчас по часовому поясу компании.
    // send(time, note) возвращает промис запроса; после успеха главная перезагружается,
    // а фокус встаёт на кнопку, которую вернёт focusAfter(ответ) уже в новой разметке
    function quickTimeModal(o) {
      var now = U.localTime(Date.now(), tz());
      var m = Ui.modal({
        title: o.title,
        sub: o.sub,
        body: '<form id="quickForm" class="form-stack" novalidate>' +
          '<label class="field quick-time"><span>' + esc(o.label) + '</span><input class="input" type="time" name="time" value="' + esc(now) + '" required><small>Сейчас ' + esc(now) + ' по времени компании — поправьте, если нужно</small></label>' +
          '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="200" value="' + esc(o.note || '') + '" placeholder="Например: телефон сел"></label>' +
          '<p class="form-error" role="alert" id="quickErr"></p></form>',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="quickForm" id="quickSave">' + esc(o.ok) + '</button>'
      });
      var form = m.el.querySelector('#quickForm'), err = m.el.querySelector('#quickErr'), save = m.el.querySelector('#quickSave');
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        err.textContent = '';
        var time = form.time.value;
        if (!U.isTime(time)) { Ui.fieldError(form.time, 'Укажите время'); form.time.focus(); return; }
        Ui.fieldError(form.time, '');
        var sent = false;
        Ui.busy(save, o.send(time, form.note.value), 'Сохраняем…').then(function (r) {
          sent = true;
          m.close();
          Ui.toast(o.done(time));
          return load().then(function () {
            refocusSoon(function () { return o.focusAfter(r || {}); });
          });
        }).catch(function (x) {
          // Ошибка после сохранения (перерисовка) — окно уже закрыто, показывать её негде и незачем
          if (sent) return;
          err.textContent = quickError(x);
          Ui.refocus(save);
        });
      });
    }
    // Дата прихода считает ядро (adminClockIn): по часам сервера и поясу компании, ночная смена после
    // полуночи относится к своей дате. Сайт передаёт только время
    function arriveModal(p) {
      var s = staffOf(p.staffId, p.shift.staffName);
      quickTimeModal({
        title: 'Отметить приход', ok: 'Отметить приход', label: 'Пришёл',
        sub: esc(s.name) + ' · смена ' + esc(p.shift.start + '–' + p.shift.end),
        send: function (time, note) { return Api.call('adminClockIn', { staffId: p.staffId, time: time, note: note }); },
        done: function (time) { return s.name + ' на смене с ' + time; },
        // Пришёл — значит, следующее действие с ним «Закончить смену»
        focusAfter: function (r) {
          var open = data.onShift.filter(function (x) { return x.staffId === p.staffId; })[0];
          return (r.entry && findButton('data-finish', r.entry.id, 'onshift')) ||
            (open && findButton('data-finish', open.entry.id, 'onshift')) ||
            personIn('plan', p.staffId);
        }
      });
    }
    // Уход раньше прихода, смену длиннее суток и уход в будущем проверяет ядро (closeEntry) — его ошибка
    // показывается в окне. Дата и время прихода не меняются
    function finishModal(o) {
      var e = o.entry, s = staffOf(o.staffId, e.staffName), tzv = tz();
      var inMs = U.parseMs(e.inAt), inTime = Ui.timeOf(e.inAt, tzv);
      // В подписи — настоящая дата прихода: после полуночи на ночной смене она вчерашняя
      var date = isFinite(inMs) ? U.localDate(inMs, tzv) : e.date;
      quickTimeModal({
        title: 'Закончить смену', ok: 'Закончить смену', label: 'Ушёл', note: e.note,
        sub: esc(s.name) + ' · пришёл ' + (date === data.today ? 'в ' : esc(Ui.dayMon(date)) + ' в ') + esc(inTime),
        send: function (time, note) { return Api.call('closeEntry', { id: e.id, time: time, note: note }); },
        done: function (time) { return s.name + ': смена закрыта в ' + time; },
        // Ушёл — его строки в «Сейчас на смене» больше нет; фокус на его имя в «По графику сегодня»
        focusAfter: function () {
          return personIn('plan', o.staffId) || $('[data-finish]', el) || $('[data-staff-days]', el) || main;
        }
      });
    }
    function tickHome() {
      var c = $('#homeClock');
      if (c) c.textContent = U.localTime(Date.now(), tz());
      $$('[data-since]', el).forEach(function (b) {
        var ms = Date.now() - U.parseMs(b.getAttribute('data-since'));
        b.lastChild.nodeValue = Ui.clock(ms).slice(0, 5);
      });
    }
    return { render: render, tick: tickHome };
  })());

  /* =========================================================
     Сотрудники
     ========================================================= */
  register('staff', (function () {
    var el, showArchived = false;
    function render(container) {
      el = container;
      draw();
      // Пришли с главной по кнопке «Добавить сотрудника» — сразу открываем форму
      if (state.openAddStaff) { state.openAddStaff = false; editor(null); }
    }
    function draw() {
      var all = state.staff.filter(function (s) { return showArchived ? s.active !== '1' : s.active === '1'; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
      var list = all.filter(inTeam);
      var archivedCount = state.staff.filter(function (s) { return s.active !== '1'; }).length;
      el.innerHTML = head('Сотрудники', activeStaff().length + ' ' + Ui.plural(activeStaff().length, 'человек', 'человека', 'человек') + ' в команде',
        (archivedCount ? '<div class="seg" role="group" aria-label="Показать"><button type="button" data-arch="0" aria-pressed="' + !showArchived + '">Работают</button><button type="button" data-arch="1" aria-pressed="' + showArchived + '">Архив · ' + archivedCount + '</button></div>' : '') +
        (!teams().length ? '<button class="btn" type="button" data-team-new>' + icon('users') + 'Разделить на команды</button>' : '') +
        '<button class="btn btn--primary" type="button" data-add>' + icon('plus') + 'Сотрудник</button>') +
        teamsBar(all) +
        (list.length ? '<div class="staff-grid">' + list.map(card).join('') + '</div>' : '<div class="card"><div class="empty"><b>' + (showArchived ? (teamFilter() && all.length ? 'В архиве нет людей из этой команды' : 'Архив пуст') : teamFilter() ? 'В этой команде пока никого' : 'Добавьте первого сотрудника') + '</b>' + (showArchived ? (teamFilter() && all.length ? 'Выберите «Все», чтобы увидеть весь архив.' : '') : teamFilter() ? 'Добавьте людей кнопкой «Изменить» у команды или в карточке сотрудника.' : 'Укажите имя и ставку — система выдаст код для входа.') + '</div></div>');
      el.querySelector('[data-add]').addEventListener('click', function () { editor(null); });
      $$('[data-tf]', el).forEach(function (b) {
        b.addEventListener('click', function () {
          var v = b.getAttribute('data-tf'), bar = b.closest('.teams-bar'), x = bar ? bar.scrollLeft : 0;
          setTeamFilter(v); draw();
          // Полоса перерисована: возвращаем прокрутку (на телефоне она листается вбок) и фокус на тот же чип
          var nb = $('.teams-bar', el); if (nb) nb.scrollLeft = x;
          var same = $$('[data-tf]', el).filter(function (c) { return c.getAttribute('data-tf') === v; })[0];
          if (same) { try { same.focus({ preventScroll: true }); } catch (e) { same.focus(); } }
        });
      });
      $$('[data-team-new]', el).forEach(function (b) { b.addEventListener('click', function () { teamEditor(null); }); });
      $$('[data-team-edit]', el).forEach(function (b) { b.addEventListener('click', function () { teamEditor(teamById(b.getAttribute('data-team-edit'))); }); });
      $$('[data-arch]', el).forEach(function (b) { b.addEventListener('click', function () { showArchived = b.getAttribute('data-arch') === '1'; draw(); }); });
      $$('[data-edit]', el).forEach(function (b) { b.addEventListener('click', function () { editor(staffById(b.getAttribute('data-edit'))); }); });
      $$('[data-days]', el).forEach(function (b) { b.addEventListener('click', function () { Admin.staffDays(b.getAttribute('data-days')); }); });
      $$('[data-pin]', el).forEach(function (b) { b.addEventListener('click', function () { resetPin(staffById(b.getAttribute('data-pin'))); }); });
      $$('[data-archive]', el).forEach(function (b) { b.addEventListener('click', function () { archive(staffById(b.getAttribute('data-archive'))); }); });
      Ui.animIn($$('.person', el), { y: 18, stagger: .05 });
    }
    // Полоса команд: фильтр + «Изменить» у каждой команды + «Новая команда»
    function teamsBar(all) {
      if (!teams().length) return '';
      var f = teamFilter();
      var count = function (id) { return all.filter(function (s) { var t = teamOf(s); return id === '_none' ? !t : !!t && t.id === id; }).length; };
      var none = count('_none');
      var btn = function (val, label, n, color) {
        return '<button class="team-chip" type="button" data-tf="' + esc(val) + '" aria-pressed="' + (f === val) + '"' + (color ? ' style="--c:' + esc(color) + '"' : '') + '>' + (color ? '<i class="team-dot" aria-hidden="true"></i>' : '') + esc(label) + ' <b>' + n + '</b></button>';
      };
      return '<div class="teams-bar" role="group" aria-label="Команды">' +
        btn('', 'Все', all.length) +
        teams().map(function (t) {
          return '<span class="team-chip-group">' + btn(t.id, t.name, count(t.id), t.color) +
            '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-team-edit="' + esc(t.id) + '" aria-label="' + esc('Изменить команду ' + t.name) + '" title="Изменить команду">' + icon('edit') + '</button></span>';
        }).join('') +
        (none || f === '_none' ? btn('_none', 'Без команды', none) : '') +
        '<button class="btn btn--sm btn--ghost" type="button" data-team-new>' + icon('plus') + 'Команда</button></div>';
    }
    // Создать или изменить команду: название, цвет, кто в ней
    function teamEditor(t) {
      var isNew = !t;
      if (!teamsSupported()) {
        Ui.modal({
          title: 'Команды пока недоступны',
          sub: esc(state.settings.teamsOff || (state.mode === 'google' ? 'Обновите Code.gs в Apps Script — после этого команды появятся.' : 'Сервер «Смены» ещё не обновлён. Команды появятся после обновления — данные не пострадают.')),
          body: '', foot: '<button class="btn" type="button" data-close>Понятно</button>'
        });
        return;
      }
      t = t || { id: '', name: '', color: SmenaCore.COLORS[teams().length % SmenaCore.COLORS.length] };
      var people = activeStaff();
      var m = Ui.modal({
        title: isNew ? 'Новая команда' : 'Команда «' + t.name + '»',
        sub: 'Например, точка или филиал («Точка на Киевской»), отдел («Кухня») или смена («Смена А»). График, табель и зарплату можно смотреть по каждой.',
        body: '<form id="teamForm" novalidate style="display:grid;gap:14px">' +
          '<label class="field"><span>Название *</span><input class="input" name="name" required maxlength="40" value="' + esc(t.name) + '" placeholder="Точка на Киевской" autocomplete="off"></label>' +
          '<div class="field"><span>Цвет</span><div class="colors" id="teamColor">' + SmenaCore.COLORS.map(function (c) { return '<button type="button" style="--c:' + c + '" data-color="' + c + '" aria-label="Цвет: ' + Ui.colorName(c) + '" title="' + Ui.colorName(c) + '" aria-pressed="' + (t.color === c) + '"></button>'; }).join('') + '</div></div>' +
          '<fieldset class="field team-members"><legend>Кто в команде</legend>' +
          (people.length ? people.map(function (s) {
            var other = teamOf(s), mine = !isNew && s.teamId === t.id;
            return '<label class="team-member"><input type="checkbox" name="m" value="' + esc(s.id) + '"' + (mine ? ' checked' : '') + '>' + Ui.avatar(s, 'sm') + '<span><b>' + esc(s.name) + '</b>' +
              (other && !mine ? '<small>сейчас: ' + esc(other.name) + '</small>' : s.position ? '<small>' + esc(s.position) + '</small>' : '') + '</span></label>';
          }).join('') : '<p class="muted">Сначала добавьте сотрудников.</p>') +
          '<small class="muted">Один человек — в одной команде: если отметить того, кто уже в другой, он перейдёт сюда.</small></fieldset>' +
          '<p class="login__error" id="teamErr" role="alert" style="text-align:left"></p></form>',
        foot: (isNew ? '' : '<button class="btn btn--ghost btn--danger" type="button" data-team-del style="margin-right:auto">' + icon('trash') + 'Удалить</button>') +
          '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="teamForm" id="teamSave">' + (isNew ? 'Создать' : 'Сохранить') + '</button>'
      });
      var color = t.color, form = m.el.querySelector('#teamForm'), err = m.el.querySelector('#teamErr');
      // Состав отправляем разницей (кого добавили, кого убрали): список на экране мог устареть,
      // а люди, добавленные в команду с другого устройства или из архива, так не потеряются
      var initial = $$('input[name="m"]:checked', form).map(function (x) { return x.value; });
      m.el.querySelector('#teamColor').addEventListener('click', function (e) {
        var b = e.target.closest('[data-color]'); if (!b) return;
        color = b.getAttribute('data-color');
        $$('#teamColor [data-color]', m.el).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var name = String(form.elements.name.value).trim();
        if (!name) { err.textContent = 'Укажите название'; form.elements.name.focus(); return; }
        var checked = $$('input[name="m"]:checked', form).map(function (x) { return x.value; });
        var req = { team: { id: t.id || undefined, name: name, color: color } };
        var add = checked.filter(function (id) { return initial.indexOf(id) < 0; });
        var remove = initial.filter(function (id) { return checked.indexOf(id) < 0; });
        if (add.length) req.add = add;
        if (remove.length) req.remove = remove;
        Ui.busy(m.el.querySelector('#teamSave'), Api.call('saveTeam', req), 'Сохраняем…').then(function (d) {
          applyTeams(d);
          m.close();
          draw();
          Ui.toast(isNew ? 'Команда «' + d.team.name + '» создана' : 'Сохранено');
        }).catch(function (x) { err.textContent = x.message; });
      });
      var del = m.el.querySelector('[data-team-del]');
      if (del) del.addEventListener('click', function () {
        Ui.confirm({ title: 'Удалить команду «' + t.name + '»?', text: 'Сотрудники останутся, просто без команды. Смены, табель и выплаты не меняются.', ok: 'Удалить', danger: true }).then(function (y) {
          if (!y) return;
          Api.call('deleteTeam', { id: t.id }).then(function (d) {
            applyTeams(d);
            m.close(); draw(); Ui.toast('Команда удалена');
          }).catch(function (x) { err.textContent = x.message; });
        });
      });
    }
    function card(s) {
      var arch = s.active !== '1';
      return '<article class="card person' + (arch ? ' is-archived' : '') + '">' +
        '<div class="person__top">' + Ui.avatar(s, 'lg') + '<div style="min-width:0"><div class="person__name">' + esc(s.name) + '</div><div class="person__pos">' + esc(s.position || '—') + '</div>' + teamBadge(s) + '</div></div>' +
        '<div class="person__meta"><div><span>Оплата</span><b>' + esc(Ui.payLabel(s, cur())) + '</b></div><div><span>Телефон</span><b>' + (s.phone ? '<a href="tel:' + esc(s.phone.replace(/\s/g, '')) + '">' + esc(s.phone) + '</a>' : '—') + '</b></div>' +
        (U.isDate(s.startDate) ? '<div><span>Работает с</span><b>' + esc(dmy(s.startDate)) + '</b></div>' : '') +
        (arch && U.isDate(s.archivedAt) ? '<div><span>В архиве с</span><b>' + esc(dmy(s.archivedAt)) + '</b></div>' : '') + '</div>' +
        (s.note ? '<p class="muted" style="font-size:13px">' + esc(s.note) + '</p>' : '') +
        '<div class="person__actions">' +
        '<button class="btn btn--sm" type="button" data-days="' + esc(s.id) + '" aria-label="' + esc('Смены: ' + s.name) + '">' + icon('calendar') + 'Смены</button>' +
        (arch ? '' : '<button class="btn btn--sm" type="button" data-edit="' + esc(s.id) + '">' + icon('edit') + 'Изменить</button><button class="btn btn--sm" type="button" data-pin="' + esc(s.id) + '">' + icon('key') + 'Новый код</button>') +
        '<button class="btn btn--sm btn--ghost" type="button" data-archive="' + esc(s.id) + '">' + icon('archive') + (arch ? 'Вернуть' : 'В архив') + '</button>' +
        '</div></article>';
    }
    function editor(s) {
      var isNew = !s;
      // Новому сотруднику «Работает с» по умолчанию — сегодня (по часовому поясу заведения)
      // Новый сотрудник при фильтре по команде сразу попадает в эту команду
      var tf = teamFilter();
      s = s || { name: '', position: '', phone: '', payType: 'hour', rate: '', color: SmenaCore.COLORS[state.staff.length % SmenaCore.COLORS.length], note: '', startDate: U.localDate(Date.now(), tz()), teamId: tf === '_none' ? '' : tf };
      var withTeams = teamsSupported() && teams().length > 0;
      var m = Ui.modal({
        title: isNew ? 'Новый сотрудник' : 'Сотрудник',
        sub: isNew ? 'После сохранения появится код для входа — передайте его сотруднику.' : '',
        body: '<form id="staffForm" class="grid2" style="display:grid" novalidate>' +
          '<label class="field" style="grid-column:1/-1"><span>Имя и фамилия *</span><input class="input" name="name" required maxlength="60" value="' + esc(s.name) + '" autocomplete="off"></label>' +
          '<label class="field"><span>Должность</span><input class="input" name="position" maxlength="60" value="' + esc(s.position) + '" placeholder="Бариста"></label>' +
          '<label class="field"><span>Телефон</span><input class="input" name="phone" type="tel" maxlength="30" value="' + esc(s.phone) + '" placeholder="+996 …"></label>' +
          (withTeams ? '<label class="field" style="grid-column:1/-1"><span>Команда</span><select class="input select" name="teamId"><option value="">Без команды</option>' +
            teams().map(function (t) { return '<option value="' + esc(t.id) + '"' + (s.teamId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>'; }).join('') +
            // Команду создали на другом устройстве, а список ещё старый — показываем её, чтобы «Сохранить» её не стёр
            (s.teamId && !teamById(s.teamId) ? '<option value="' + esc(s.teamId) + '" selected>Другая команда (обновите страницу)</option>' : '') +
            '</select></label>' : '') +
          '<div class="field" style="grid-column:1/-1"><span>Как платим</span><div class="seg" role="group" aria-label="Тип оплаты" id="payType">' +
          ['hour', 'shift', 'month'].map(function (p) { return '<button type="button" data-pay="' + p + '" aria-pressed="' + (s.payType === p) + '">' + Ui.PAY_NAMES[p] + '</button>'; }).join('') + '</div></div>' +
          '<label class="field"><span id="rateLabel">Ставка</span><input class="input" name="rate" inputmode="decimal" value="' + esc(s.rate) + '" placeholder="0"></label>' +
          '<div class="field"><span>Цвет в графике</span><div class="colors" id="colorPick">' + SmenaCore.COLORS.map(function (c) { return '<button type="button" style="--c:' + c + '" data-color="' + c + '" aria-label="Цвет: ' + Ui.colorName(c) + '" title="' + Ui.colorName(c) + '" aria-pressed="' + (s.color === c) + '"></button>'; }).join('') + '</div></div>' +
          '<label class="field"><span>Работает с</span><input class="input" type="date" name="startDate" value="' + esc(U.isDate(s.startDate) ? s.startDate : '') + '"><small>Оклад считается с этой даты</small></label>' +
          '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="300" value="' + esc(s.note) + '" placeholder="Например: только выходные"></label>' +
          '<p class="login__error" id="staffErr" role="alert" style="grid-column:1/-1;text-align:left"></p></form>',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="staffForm" id="staffSave">' + (isNew ? 'Добавить' : 'Сохранить') + '</button>'
      });
      var payType = s.payType, color = s.color;
      var form = m.el.querySelector('#staffForm');
      var team0 = form.elements.teamId ? form.elements.teamId.value : '';
      var rateLabel = function () { m.el.querySelector('#rateLabel').textContent = payType === 'hour' ? 'Ставка за час, ' + cur() : payType === 'shift' ? 'Ставка за смену, ' + cur() : 'Оклад в месяц, ' + cur(); };
      rateLabel();
      m.el.querySelector('#payType').addEventListener('click', function (e) {
        var b = e.target.closest('[data-pay]'); if (!b) return;
        payType = b.getAttribute('data-pay');
        $$('[data-pay]', m.el).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        rateLabel();
      });
      m.el.querySelector('#colorPick').addEventListener('click', function (e) {
        var b = e.target.closest('[data-color]'); if (!b) return;
        color = b.getAttribute('data-color');
        $$('[data-color]', m.el).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var f = new FormData(form);
        var payload = { id: isNew ? undefined : s.id, name: f.get('name'), position: f.get('position'), phone: f.get('phone'), payType: payType, rate: f.get('rate'), color: color, note: f.get('note'), startDate: String(f.get('startDate') || '') };
        // Команду отправляем, только если её выбрали или поменяли — иначе правка имени не трогает команду
        if (withTeams && (isNew || String(f.get('teamId') || '') !== team0)) payload.teamId = String(f.get('teamId') || '');
        if (!String(payload.name).trim()) { m.el.querySelector('#staffErr').textContent = 'Укажите имя'; return; }
        if (payload.startDate && !U.isDate(payload.startDate)) { m.el.querySelector('#staffErr').textContent = 'Укажите дату «Работает с» полностью'; return; }
        Ui.busy(m.el.querySelector('#staffSave'), Api.call('saveStaff', { staff: payload }), 'Сохраняем…').then(function (d) {
          upsert(state.staff, d.staff);
          m.close();
          draw();
          if (d.pin) codeModal(d.staff, d.pin, true);
          else Ui.toast('Сохранено');
        }).catch(function (x) { m.el.querySelector('#staffErr').textContent = x.message; });
      });
    }
    function resetPin(s) {
      Ui.confirm({ title: 'Выдать новый код?', text: 'Старый код ' + s.name + ' перестанет работать, а вход на его телефоне сбросится.', ok: 'Выдать новый код' }).then(function (yes) {
        if (!yes) return;
        Api.call('resetPin', { id: s.id }).then(function (d) { upsert(state.staff, d.staff); codeModal(d.staff, d.pin, false); }).catch(Ui.error);
      });
    }
    function archive(s) {
      var toArchive = s.active === '1';
      var go = function () {
        Api.call('archiveStaff', { id: s.id, active: !toArchive }).then(function (d) {
          upsert(state.staff, d.staff); draw();
          // Архив не меняет сам код: после возврата прежний код снова пускает в кабинет
          Ui.toast(toArchive ? s.name + ' — в архиве. История сохранена.' : s.name + ' снова в команде. Прежний код снова действует — если нужно, выдайте новый.');
        }).catch(Ui.error);
      };
      if (!toArchive) return go();
      Ui.confirm({ title: 'Убрать ' + s.name + ' в архив?', text: 'Войти по коду будет нельзя. Отметки и выплаты останутся в табеле и ведомости.', ok: 'В архив', danger: true }).then(function (y) { if (y) go(); });
    }
    function codeModal(s, pin, isNew) {
      var link = Api.workerLink();
      var mode = Api.mode();
      var cloud = mode === 'cloud' && Api.biz();
      // В облаке добавляем код компании: без ссылки сотрудник на экране входа сначала вводит его, потом свой код
      var bizPart = cloud ? ' Код компании: ' + Api.bizLabel() + '.' : '';
      var text = 'Здравствуйте, ' + s.name.split(' ')[0] + '! Ваш код для входа в «Смену»: ' + pin + '.' + bizPart + ' Ссылка: ' + link;
      // QR со ссылкой: сотрудник рядом — наводит камеру на экран, и телефон сразу запоминает компанию (или таблицу)
      var share = mode === 'demo' ? '' :
        '<div class="share code-share"><div class="qr qr--sm" aria-hidden="true">' + Ui.qrSvg(link) + '</div><div class="share__side">' +
        (cloud ? bizCodeRow() : '') +
        // Ссылку показываем и текстом: её видно, можно продиктовать или переписать
        '<p class="code-share__link"><span class="muted">Ссылка: </span>' + esc(link) + '</p>' +
        '<p class="muted code-share__note">' + (cloud
          ? 'Отправьте сообщение целиком: в нём код сотрудника, код компании и ссылка. Сотрудник рядом — пусть наведёт камеру на QR, а потом введёт свой код.'
          : 'Отправьте сообщение целиком: в нём код и ссылка на вашу таблицу. Сотрудник рядом — пусть наведёт камеру на QR, а потом введёт свой код.') + '</p>' +
        '</div></div>';
      Ui.modal({
        title: isNew ? s.name + ' добавлен(а)' : 'Новый код для ' + s.name,
        sub: 'Код показывается один раз — потом его можно только перевыпустить.',
        body: '<div class="code-big" aria-label="Код ' + esc(pin.split('').join(' ')) + '">' + esc(pin.slice(0, 3) + ' ' + pin.slice(3)) + '</div>' + share +
          '<div class="row" style="justify-content:center"><button class="btn btn--primary" type="button" data-copy-msg>' + icon('copy') + 'Скопировать сообщение</button>' +
          '<a class="btn" target="_blank" rel="noopener" href="https://wa.me/' + esc((s.phone || '').replace(/\D/g, '')) + '?text=' + encodeURIComponent(text) + '">WhatsApp</a>' +
          '<a class="btn" target="_blank" rel="noopener" href="https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text) + '">Telegram</a></div>',
        foot: '<button class="btn" type="button" data-close>Готово</button>',
        onOpen: function (el2) {
          // Копируем всё сообщение, а не только 6 цифр: без кода компании и ссылки сотрудник не войдёт
          el2.querySelector('[data-copy-msg]').addEventListener('click', function () { Ui.copy(text); });
          bindBizCopy(el2);
          Ui.pop(el2.querySelector('.code-big'));
        }
      });
    }
    return { render: render };
  })());

  /* =========================================================
     Настройки
     ========================================================= */
  register('settings', (function () {
    var el;
    function browserZone() {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
    }
    // Подсказка под поясом. Ядро хранит постоянный сдвиг, поэтому про Киев честно говорим: часы там переводят, пояс меняете вы
    function tzHint(v) {
      v = String(v);
      var kyiv = /^Europe\/(Kyiv|Kiev)$/.test(browserZone());
      if (v === '120' || (v === '180' && kyiv)) return 'Киев переводит часы в конце марта (на UTC+3) и в конце октября (на UTC+2). Сам пояс не поменяется — переключите его здесь.';
      return 'По нему считаются смены, опоздания и границы дня.';
    }
    function render(container) {
      el = container;
      var s = state.settings;
      var cloud = state.mode === 'cloud';
      // Пояс в ядре — постоянный сдвиг. Киев переводит часы, поэтому он есть и в UTC+2 (зима), и в UTC+3 (лето)
      var tzOptions = [[120, 'UTC+2 — Киев (зимнее время)'], [180, 'UTC+3 — Москва, Минск, Киев (летнее время)'], [240, 'UTC+4 — Баку, Тбилиси, Ереван'], [300, 'UTC+5 — Ташкент, Алматы, Душанбе'], [360, 'UTC+6 — Бишкек'], [420, 'UTC+7 — Новосибирск'], [480, 'UTC+8'], [600, 'UTC+10 — Владивосток']];
      if (!tzOptions.some(function (o) { return String(o[0]) === s.tzOffset; })) tzOptions.push([+s.tzOffset, 'UTC' + (s.tzOffset >= 0 ? '+' : '') + (s.tzOffset / 60)]);
      el.innerHTML = head('Настройки', 'Компания, учёт времени, шаблоны смен и доступ') +
        '<div class="settings">' +
        // Компания
        '<form class="card" data-form="company"><div class="card__head"><h2>Компания</h2></div><div class="card__body">' +
        '<label class="field"><span>Название</span><input class="input" name="businessName" maxlength="60" value="' + esc(s.businessName) + '"></label>' +
        '<div class="grid2"><label class="field"><span>Валюта</span><input class="input" name="currency" maxlength="10" value="' + esc(s.currency) + '"></label>' +
        '<div class="field"><label for="setTz">Часовой пояс</label><select class="input select" id="setTz" name="tzOffset" aria-describedby="setTzHint">' + tzOptions.map(function (o) { return '<option value="' + o[0] + '"' + (String(o[0]) === s.tzOffset ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
        '<small id="setTzHint">' + esc(tzHint(s.tzOffset)) + '</small></div></div>' +
        toggle('workerSeesMoney', 'Сотрудники видят свои деньги', 'Сколько начислено, премии, штрафы и сколько к выплате', s.workerSeesMoney === '1') +
        '<div class="row"><button class="btn btn--primary" type="submit">Сохранить</button></div></div></form>' +
        // Учёт времени
        '<form class="card" data-form="time"><div class="card__head"><h2>Учёт времени и зарплата</h2></div><div class="card__body">' +
        '<div class="field"><span>Откуда брать часы</span><div class="radio-list">' +
        radio('hoursSource', 'actual', 'Только по отметкам', 'Сотрудники отмечают приход и уход — платим за фактическое время', s.hoursSource) +
        radio('hoursSource', 'mixed', 'Отметки, а где их нет — по графику', 'Удобно, пока не все привыкли отмечаться', s.hoursSource) +
        radio('hoursSource', 'plan', 'Только по графику', 'Без отметок: отработанным считается каждый прошедший день графика', s.hoursSource) +
        '</div></div>' +
        '<div class="grid3"><label class="field"><span>Льгота на опоздание</span><select class="input select" name="lateGrace">' + [0, 5, 10, 15, 30].map(function (v) { return '<option value="' + v + '"' + (String(v) === s.lateGrace ? ' selected' : '') + '>' + (v ? v + ' мин' : 'нет') + '</option>'; }).join('') + '</select></label>' +
        '<label class="field"><span>Округлять время</span><select class="input select" name="roundMinutes">' + [0, 5, 10, 15, 30].map(function (v) { return '<option value="' + v + '"' + (String(v) === s.roundMinutes ? ' selected' : '') + '>' + (v ? 'до ' + v + ' мин' : 'нет') + '</option>'; }).join('') + '</select></label>' +
        '<label class="field"><span>Выплаты</span><select class="input select" name="payPeriod"><option value="month"' + (s.payPeriod === 'month' ? ' selected' : '') + '>раз в месяц</option><option value="half"' + (s.payPeriod === 'half' ? ' selected' : '') + '>2 раза в месяц</option></select></label></div>' +
        toggle('deductBreak', 'Вычитать перерыв по графику', 'Из фактических часов уберём перерыв смены, если отработано больше 4 часов', s.deductBreak === '1') +
        '<label class="field"><span>Смена считается забытой через, часов</span><input class="input" name="staleHours" inputmode="numeric" value="' + esc(s.staleHours) + '" style="max-width:120px"><small>Но не раньше чем через 2 часа после конца смены по графику. После этого её нужно закрыть вручную, а сотрудник может начать новую</small></label>' +
        '<div class="row"><button class="btn btn--primary" type="submit">Сохранить</button></div></div></form>' +
        // Шаблоны
        '<form class="card" data-form="templates"><div class="card__head"><h2>Шаблоны смен</h2><span class="muted" style="font-size:13px">для кисти в графике</span></div><div class="card__body"><div id="tplList" style="display:grid;gap:8px"></div>' +
        '<div class="row"><button class="btn btn--sm" type="button" data-tpl-add>' + icon('plus') + 'Шаблон</button><span style="flex:1"></span><button class="btn btn--primary" type="submit">Сохранить</button></div></div></form>' +
        // Геозона
        '<form class="card" data-form="geo"><div class="card__head"><h2>Отметка только на месте</h2></div><div class="card__body">' +
        toggle('geoOn', 'Проверять геолокацию', 'Начать смену можно только рядом с рабочим местом', U.num(s.geoRadius) > 0) +
        '<div class="grid3"><label class="field"><span>Широта</span><input class="input" name="geoLat" inputmode="decimal" value="' + esc(s.geoLat) + '" placeholder="42.8746"></label>' +
        '<label class="field"><span>Долгота</span><input class="input" name="geoLng" inputmode="decimal" value="' + esc(s.geoLng) + '" placeholder="74.5698"></label>' +
        '<label class="field"><span>Радиус, м</span><input class="input" name="geoRadius" inputmode="numeric" value="' + esc(U.num(s.geoRadius) > 0 ? s.geoRadius : '150') + '"></label></div>' +
        '<div class="row"><button class="btn btn--sm" type="button" data-geo-here>' + icon('pin') + 'Взять мои координаты</button><a class="btn btn--sm btn--ghost" id="geoMap" target="_blank" rel="noopener" href="#">Открыть на карте</a><span style="flex:1"></span><button class="btn btn--primary" type="submit">Сохранить</button></div></div></form>' +
        // Данные и доступ: в облаке — код компании, выгрузка, код восстановления; в Google — как раньше; в демо — сброс
        dataCards() +
        // Логин и пароль
        '<form class="card" data-form="password" autocomplete="off" novalidate><div class="card__head"><h2>Вход администратора</h2></div><div class="card__body">' +
        '<div class="field"><label for="setLogin">Логин</label><input class="input" id="setLogin" name="newLogin" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" value="' + esc(state.adminLogin || '') + '">' +
        '<small>' + (cloud ? 'Логин один на весь сервис — по нему вы входите с любого устройства. ' : '') + 'Буквы, цифры, точка, дефис, _ или @ — от 3 до 32 символов</small></div>' +
        '<div class="field"><label for="setNewPass">Новый пароль</label><input class="input" type="password" id="setNewPass" name="newPassword" autocomplete="new-password" minlength="6" maxlength="128" placeholder="Оставьте пустым, если не меняете"><small>Не короче 6 символов</small></div>' +
        '<div class="field"><label for="setOldPass">Текущий пароль</label><input class="input" type="password" id="setOldPass" name="oldPassword" autocomplete="current-password" maxlength="128" required><small>Нужен для подтверждения. После сохранения другие входы в админку сбросятся.</small></div>' +
        '<div class="row"><button class="btn btn--primary" type="submit">Сохранить вход</button></div></div></form>' +
        (cloud ? deleteCard() : '') +
        '</div>';
      renderTemplates(s.templatesList);
      bind();
      updateMapLink();
      Ui.animIn($$('.settings > .card', el), { y: 18, stagger: .05 });
    }
    // Карточки «Данные и доступ» под режим устройства
    function dataCards() {
      var tools = '<div class="row"><button class="btn" type="button" data-action="staff-link">' + icon('qr') + 'Ссылка и QR для сотрудников</button>' +
        '<button class="btn" type="button" data-reset-locks>' + icon('key') + 'Сбросить блокировку входа</button></div>';
      if (state.mode === 'demo') {
        return '<section class="card"><div class="card__head"><h2>Данные и доступ</h2></div><div class="card__body">' +
          '<div class="alert">' + icon('alert') + '<div><b>Сейчас демо-режим.</b> Данные хранятся только в этом браузере. Свой кабинет создаётся за минуту — нужны только название, логин и пароль.</div></div>' +
          '<div class="row"><button class="btn btn--accent" type="button" data-create>' + icon('plus') + 'Создать свой кабинет</button><button class="btn" type="button" data-connect>' + icon('sheet') + 'Своя Google-таблица</button><button class="btn btn--danger" type="button" data-reset-demo>Сбросить демо</button></div>' +
          tools + '</div></section>';
      }
      if (state.mode === 'google') {
        return '<section class="card"><div class="card__head"><h2>Данные и доступ</h2></div><div class="card__body">' +
          '<div class="alert" style="background:var(--green-bg)">' + icon('check') + '<div><b>Подключена Google-таблица.</b> Все записи — на листах «Сотрудники», «График», «Табель», «Начисления».</div></div><div class="row"><button class="btn" type="button" data-connect>' + icon('sheet') + 'Подключение</button></div>' +
          tools + '</div></section>';
      }
      var link = Api.workerLink();
      return '<section class="card"><div class="card__head"><h2>Код компании и ссылка</h2></div><div class="card__body">' +
        '<p class="muted card__lead">Сотрудник открывает ссылку один раз — телефон запоминает компанию. Без ссылки он вводит код компании на экране входа, а потом свой код.</p>' +
        bizCodeRow() +
        '<div class="share"><div class="qr qr--sm">' + Ui.qrSvg(link) + '</div><div class="share__side">' +
        '<div class="copy-field"><input class="input" readonly value="' + esc(link) + '" aria-label="Ссылка для сотрудников"><button class="btn btn--primary" type="button" data-copy-link aria-label="Скопировать ссылку для сотрудников">' + icon('copy') + 'Скопировать</button></div>' +
        '<div class="row"><button class="btn btn--sm" type="button" data-action="staff-link">' + icon('share') + 'Отправить или распечатать QR</button></div></div></div>' +
        '</div></section>' +
        '<section class="card"><div class="card__head"><h2>Данные и доступ</h2></div><div class="card__body">' +
        '<div class="alert alert--info">' + icon('cloud') + '<div><b>Данные — в облаке «Смены».</b> У вашей компании отдельное хранилище на серверах Cloudflare. Пароли храним только в виде необратимых хешей.</div></div>' +
        '<ul class="actions-list">' +
        '<li><div><b>Скачать все данные</b><small>Один файл JSON: сотрудники, график, отметки, начисления и настройки</small></div><button class="btn btn--sm" type="button" data-export-all>' + icon('download') + 'Скачать</button></li>' +
        '<li><div><b>Новый код восстановления</b><small>Потеряли код — выпустите новый, старый сразу перестанет работать</small></div><button class="btn btn--sm" type="button" data-new-recovery>' + icon('key') + 'Выпустить</button></li>' +
        '<li><div><b>Блокировка входа</b><small>Обнулить неверные попытки по компании. Пауза для одной сети (Wi‑Fi, мобильный интернет) снимается сама</small></div><button class="btn btn--sm" type="button" data-reset-locks>' + icon('lock') + 'Сбросить</button></li>' +
        '</ul></div></section>';
    }
    function deleteCard() {
      return '<section class="card card--danger"><div class="card__head"><h2>Удалить кабинет</h2></div><div class="card__body">' +
        '<p class="muted card__lead">Сотрёт сотрудников, график, табель, начисления и настройки без возможности восстановления. Логин освободится, ссылка и код компании перестанут работать. Если данные могут понадобиться — сначала скачайте их.</p>' +
        '<div class="row"><button class="btn btn--danger-solid" type="button" data-delete-biz>' + icon('trash') + 'Удалить кабинет</button></div>' +
        '</div></section>';
    }

    /* ----- Облако: выгрузка, код восстановления, удаление ----- */
    function exportAll(btn) {
      Ui.busy(btn, Api.call('exportAll'), 'Готовим файл…').then(function (d) {
        var date = U.localDate(Date.now(), tz());
        Ui.download('smena-' + (Api.biz() || 'data') + '-' + date + '.json', JSON.stringify(d, null, 2), 'application/json;charset=utf-8');
        Ui.toast('Файл с данными скачан');
      }).catch(Ui.error);
    }
    function newRecoveryModal() {
      var next = null;
      var m = Ui.modal({
        title: 'Новый код восстановления',
        sub: 'Старый код перестанет работать сразу после выпуска нового.',
        body: '<form id="nrcForm" class="form-stack" novalidate><div class="field"><label for="nrcPass">Текущий пароль</label><input class="input" type="password" id="nrcPass" autocomplete="current-password" maxlength="128" required><small>Нужен для подтверждения</small></div><p class="form-error" id="nrcError" role="alert"></p></form>',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="nrcForm" id="nrcSubmit">Выпустить код</button>',
        onClose: function () { var n = next; next = null; if (n) n(); }
      });
      var form = m.el.querySelector('#nrcForm'), pass = m.el.querySelector('#nrcPass'), general = m.el.querySelector('#nrcError');
      var submit = m.el.querySelector('#nrcSubmit');
      pass.addEventListener('input', function () { Ui.fieldError(pass, ''); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        general.textContent = '';
        if (!pass.value) { Ui.fieldError(pass, 'Введите текущий пароль'); Ui.shake(pass); pass.focus(); return; }
        Ui.busy(submit, Api.call('newRecoveryCode', { password: pass.value }), 'Выпускаем код…').then(function (d) {
          pass.value = '';
          next = function () {
            Start.recoveryCodeModal(d.recoveryCode, {
              title: 'Новый код восстановления',
              sub: 'Старый код больше не работает. Сохраните новый — показываем один раз.',
              biz: Api.biz(), login: state.adminLogin, businessName: state.settings.businessName,
              ok: 'Готово'
            });
          };
          // Старый код уже сгорел: если окно закрыли во время запроса, новый код всё равно показываем
          if (m.el.parentNode) m.close(); else { var n = next; next = null; n(); }
        }).catch(function (x) {
          if (x.code === 'password') { Ui.fieldError(pass, x.message); Ui.shake(pass); pass.select(); pass.focus(); }
          else { general.textContent = x.message; Ui.refocus(submit); }
        });
      });
    }
    // Сброс блокировки входа. В облаке — только с текущим паролем: без него украденный токен
    // позволял бы снимать паузу после неверных паролей и подбирать пароль без конца
    function resetLocksModal(btn) {
      if (state.mode !== 'cloud') {
        Ui.confirm({ title: 'Сбросить блокировку входа?', text: 'Счётчики неверных попыток обнулятся — сотрудники и администратор смогут войти сразу, без ожидания.', ok: 'Сбросить' }).then(function (y) {
          if (!y) return;
          Ui.busy(btn, Api.call('resetLoginLocks'), 'Сбрасываем…').then(function () {
            Ui.toast('Блокировка входа снята');
          }).catch(Ui.error);
        });
        return;
      }
      var m = Ui.modal({
        title: 'Сбросить блокировку входа?',
        sub: 'Обнулим неверные попытки по вашей компании: коды сотрудников, пароль администратора и код восстановления.',
        body: '<form id="rlForm" class="form-stack" novalidate>' +
          '<p class="muted form-note">Если много неверных кодов или паролей пришло с одной сети (общий Wi‑Fi, мобильный интернет), пауза для этой сети снимется сама: для кодов сотрудников — в течение 15 минут, для пароля и кода восстановления — в течение часа. Эту паузу кнопка не снимает.</p>' +
          '<div class="field"><label for="rlPass">Текущий пароль</label><input class="input" type="password" id="rlPass" autocomplete="current-password" maxlength="128" required><small>Нужен для подтверждения</small></div>' +
          '<p class="form-error" id="rlError" role="alert"></p></form>',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="rlForm" id="rlSubmit">Сбросить</button>'
      });
      var form = m.el.querySelector('#rlForm'), pass = m.el.querySelector('#rlPass'), general = m.el.querySelector('#rlError');
      var submit = m.el.querySelector('#rlSubmit');
      pass.addEventListener('input', function () { Ui.fieldError(pass, ''); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        general.textContent = '';
        if (!pass.value) { Ui.fieldError(pass, 'Введите текущий пароль'); Ui.shake(pass); pass.focus(); return; }
        Ui.busy(submit, Api.call('resetLoginLocks', { password: pass.value }), 'Сбрасываем…').then(function () {
          pass.value = '';
          m.close();
          Ui.toast('Неверные попытки по компании обнулены — можно входить');
        }).catch(function (x) {
          if (x.code === 'password') { Ui.fieldError(pass, x.message); Ui.shake(pass); pass.select(); pass.focus(); }
          else { general.textContent = x.message; Ui.refocus(submit); }
        });
      });
    }
    function deleteBizModal() {
      var name = String(state.settings.businessName || '').trim();
      var m = Ui.modal({
        title: 'Удалить кабинет навсегда?',
        sub: 'Сотрудники, график, табель, начисления и настройки сотрутся без возможности восстановления. Логин освободится, ссылка и код компании перестанут работать.',
        body: '<form id="delForm" class="form-stack" novalidate>' +
          '<div class="alert alert--red">' + icon('alert') + '<div>Нужна копия? Сначала <button class="linklike" type="button" data-del-export>скачайте все данные</button>.</div></div>' +
          '<div class="field"><label for="delName">Чтобы подтвердить, введите название бизнеса: <b class="del-name">' + esc(name) + '</b></label><input class="input" id="delName" autocomplete="off" spellcheck="false" required></div>' +
          '<div class="field"><label for="delPass">Пароль администратора</label><input class="input" type="password" id="delPass" autocomplete="current-password" maxlength="128" required></div>' +
          '<p class="form-error" id="delError" role="alert"></p></form>',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--danger-solid" type="submit" form="delForm" id="delSubmit" disabled>' + icon('trash') + 'Удалить кабинет</button>'
      });
      var el2 = m.el, form = el2.querySelector('#delForm'), nameEl = el2.querySelector('#delName'), passEl = el2.querySelector('#delPass');
      var submit = el2.querySelector('#delSubmit'), general = el2.querySelector('#delError');
      // Название сравниваем как сервер: кавычки любые («», "", “”), регистр и лишние пробелы не важны
      var norm = function (v) { return String(v || '').replace(/[«»“”„‟"'‘’]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase(); };
      var matches = function () { return norm(nameEl.value) === norm(name); };
      var hintTimer = null;
      var MISMATCH = 'Название пока не совпадает с «' + name + '». Кавычки и заглавные буквы можно любые.';
      // Подсказка, почему кнопка серая: сразу при уходе из поля, а пока печатают — после паузы, чтобы не мигала на каждой букве
      var hint = function () {
        clearTimeout(hintTimer);
        var bad = nameEl.value.trim() !== '' && !matches();
        if (bad) general.textContent = MISMATCH;
        else if (general.textContent === MISMATCH) general.textContent = '';
      };
      // Кнопка оживает, только когда название совпало и есть пароль
      var check = function () { submit.disabled = !(matches() && passEl.value.length > 0); };
      form.addEventListener('input', function (e) {
        if (e.target.getAttribute('aria-invalid')) Ui.fieldError(e.target, '');
        check();
        if (e.target === nameEl) {
          clearTimeout(hintTimer);
          if (matches() || !nameEl.value.trim()) hint(); else hintTimer = setTimeout(hint, 700);
        }
      });
      nameEl.addEventListener('blur', hint);
      el2.querySelector('[data-del-export]').addEventListener('click', function (e) { exportAll(e.currentTarget); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        clearTimeout(hintTimer);
        general.textContent = '';
        check();
        if (submit.disabled) { hint(); return; }
        // Совпадение уже проверено — серверу отправляем название так, как оно записано в кабинете
        Ui.busy(submit, Api.call('deleteBusiness', { password: passEl.value, confirm: name }), 'Удаляем…').then(function () {
          // Кабинета больше нет: забываем вход и компанию и возвращаемся на стартовую страницу
          Api.logout();
          Api.forgetBiz();
          passEl.value = '';
          submit.disabled = true;
          Ui.toast('Кабинет удалён. Спасибо, что пользовались «Сменой»');
          setTimeout(function () {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (x) { /* file:// */ }
            location.reload();
          }, 1400);
        }).catch(function (x) {
          var target = x.code === 'password' ? passEl : x.code === 'bad' && /назван/i.test(String(x.message || '')) ? nameEl : null;
          if (target) { Ui.fieldError(target, x.message); Ui.shake(target); target.focus(); }
          else { general.textContent = x.message; Ui.refocus(submit.disabled ? passEl : submit); }
        });
      });
    }

    function toggle(name, title, sub, on) {
      return '<label class="switch"><span><b style="font-weight:600;font-size:14px">' + esc(title) + '</b><br><small class="muted" style="font-size:12.5px">' + esc(sub) + '</small></span><input type="checkbox" name="' + name + '"' + (on ? ' checked' : '') + '><span class="switch__track" aria-hidden="true"></span></label>';
    }
    function radio(name, value, title, sub, current) {
      return '<label class="radio"><input type="radio" name="' + name + '" value="' + value + '"' + (current === value ? ' checked' : '') + '><span><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span></label>';
    }
    function renderTemplates(list) {
      var box = $('#tplList', el);
      box.innerHTML = list.map(function (t, i) {
        return '<div class="tpl-row" data-tpl><input class="input" aria-label="Название" name="tname" value="' + esc(t.name) + '" maxlength="24" placeholder="Название">' +
          '<input class="input" aria-label="Начало" type="time" name="tstart" value="' + esc(t.start) + '"><input class="input" aria-label="Конец" type="time" name="tend" value="' + esc(t.end) + '">' +
          '<select class="input select" aria-label="Перерыв" name="tbreak">' + [0, 15, 30, 45, 60, 90, 120].map(function (v) { return '<option value="' + v + '"' + (v === +t.breakMin ? ' selected' : '') + '>' + (v ? v + ' мин' : 'без перерыва') + '</option>'; }).join('') + '</select>' +
          '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-tpl-del aria-label="Удалить шаблон">' + icon('trash') + '</button></div>';
      }).join('') || '<p class="muted">Шаблонов нет — добавьте хотя бы один.</p>';
    }
    function collectTemplates() {
      return $$('[data-tpl]', el).map(function (row) {
        return { name: row.querySelector('[name=tname]').value, start: row.querySelector('[name=tstart]').value, end: row.querySelector('[name=tend]').value, breakMin: +row.querySelector('[name=tbreak]').value };
      }).filter(function (t) { return U.isTime(t.start) && U.isTime(t.end); });
    }
    function updateMapLink() {
      var f = el.querySelector('[data-form=geo]');
      var lat = f.geoLat.value.replace(',', '.'), lng = f.geoLng.value.replace(',', '.');
      var a = $('#geoMap', el);
      if (lat && lng) { a.href = 'https://www.openstreetmap.org/?mlat=' + encodeURIComponent(lat) + '&mlon=' + encodeURIComponent(lng) + '#map=18/' + encodeURIComponent(lat) + '/' + encodeURIComponent(lng); a.hidden = false; }
      else a.hidden = true;
    }
    function save(btn, settings) {
      return Ui.busy(btn, Api.call('saveSettings', { settings: settings }), 'Сохраняем…').then(function (d) {
        state.settings = d.settings;
        $('#sideBiz').textContent = d.settings.businessName;
        $('#mBiz').textContent = d.settings.businessName;
        Ui.toast('Настройки сохранены');
        return d;
      }).catch(Ui.error);
    }
    function bind() {
      // Обработчики вешаем на обёртку .settings, а не на общий #appMain: обёртка создаётся заново
      // при каждом показе экрана, иначе при повторном заходе обработчики копились бы и формы
      // отправлялись по нескольку раз
      var box = $('.settings', el);
      box.addEventListener('submit', function (e) {
        var form = e.target.closest('form[data-form]');
        if (!form) return;
        e.preventDefault();
        var btn = form.querySelector('[type=submit]');
        var kind = form.getAttribute('data-form');
        if (kind === 'company') save(btn, { businessName: form.businessName.value, currency: form.currency.value, tzOffset: form.tzOffset.value, workerSeesMoney: form.workerSeesMoney.checked ? '1' : '0' });
        if (kind === 'time') save(btn, { hoursSource: form.querySelector('[name=hoursSource]:checked').value, lateGrace: form.lateGrace.value, roundMinutes: form.roundMinutes.value, payPeriod: form.payPeriod.value, deductBreak: form.deductBreak.checked ? '1' : '0', staleHours: form.staleHours.value });
        if (kind === 'templates') {
          var list = collectTemplates();
          if (!list.length) return Ui.toast('Нужен хотя бы один шаблон с началом и концом', 'error');
          save(btn, { templates: list }).then(function (d) { if (d) renderTemplates(d.settings.templatesList); });
        }
        if (kind === 'geo') {
          var on = form.geoOn.checked;
          if (on && (!form.geoLat.value || !form.geoLng.value)) return Ui.toast('Укажите координаты или нажмите «Взять мои координаты»', 'error');
          save(btn, { geoLat: form.geoLat.value.replace(',', '.'), geoLng: form.geoLng.value.replace(',', '.'), geoRadius: on ? (form.geoRadius.value || 150) : 0 });
        }
        if (kind === 'password') {
          Ui.clearErrors(form);
          var bad = function (input, text) { Ui.fieldError(input, text); Ui.shake(input); input.focus(); };
          if (!form.oldPassword.value) return bad(form.oldPassword, 'Введите текущий пароль');
          if (form.newPassword.value && form.newPassword.value.length < 6) return bad(form.newPassword, 'Пароль — не короче 6 символов');
          Ui.busy(btn, Api.call('changeCredentials', { oldPassword: form.oldPassword.value, newLogin: form.newLogin.value, newPassword: form.newPassword.value }), 'Сохраняем…').then(function (d) {
            var s = Api.session();
            Api.saveSession({ token: d.token, role: 'admin', name: s ? s.name : '' });
            state.adminLogin = d.login;
            form.newPassword.value = '';
            form.oldPassword.value = '';
            form.newLogin.value = d.login;
            Ui.toast('Вход сохранён. Логин: ' + d.login);
          }).catch(function (x) {
            // Ошибку показываем у того поля, к которому она относится; занятый логин — у логина
            var msg = String(x.message || '');
            var target = x.code === 'taken' ? form.newLogin
              : x.code === 'password' ? form.oldPassword
                : x.code === 'bad' && /парол/i.test(msg) ? form.newPassword
                  : x.code === 'bad' && /логин/i.test(msg) ? form.newLogin : null;
            if (target) bad(target, msg); else { Ui.error(x); Ui.refocus(btn); }
          });
        }
      });
      box.addEventListener('click', function (e) {
        if (e.target.closest('[data-tpl-add]')) {
          var list = collectTemplates();
          list.push({ name: 'Новая', start: '10:00', end: '19:00', breakMin: 60 });
          renderTemplates(list);
          var last = $$('[data-tpl]', el).pop();
          if (last) { last.querySelector('input').focus(); Ui.pop(last); }
        }
        var del = e.target.closest('[data-tpl-del]');
        if (del) { del.closest('[data-tpl]').remove(); }
        if (e.target.closest('[data-geo-here]')) {
          if (!navigator.geolocation) return Ui.toast('Браузер не умеет определять место', 'error');
          var b = e.target.closest('[data-geo-here]');
          Ui.busy(b, new Promise(function (resolve) {
            navigator.geolocation.getCurrentPosition(function (p) {
              var f = el.querySelector('[data-form=geo]');
              f.geoLat.value = p.coords.latitude.toFixed(6);
              f.geoLng.value = p.coords.longitude.toFixed(6);
              f.geoOn.checked = true;
              updateMapLink();
              Ui.toast('Координаты взяты, точность ±' + Math.round(p.coords.accuracy) + ' м. Нажмите «Сохранить».');
              resolve();
            }, function () { Ui.toast('Не удалось определить место — разрешите геолокацию', 'error'); resolve(); }, { enableHighAccuracy: true, timeout: 15000 });
          }), 'Определяем место…');
        }
        if (e.target.closest('[data-connect]')) Start.openConnect();
        if (e.target.closest('[data-copy-link]')) Ui.copy(Api.workerLink());
        if (e.target.closest('[data-copy-biz]')) Ui.copy(Api.bizLabel());
        var exp = e.target.closest('[data-export-all]');
        if (exp) exportAll(exp);
        if (e.target.closest('[data-new-recovery]')) newRecoveryModal();
        if (e.target.closest('[data-delete-biz]')) deleteBizModal();
        if (e.target.closest('[data-create]')) {
          // Из демо — на стартовую страницу сразу с окном «Создать кабинет»
          Api.logout();
          try { history.replaceState(null, '', location.pathname + location.search + '#create'); } catch (x) { /* file:// */ }
          location.reload();
        }
        if (e.target.closest('[data-reset-demo]')) {
          Ui.confirm({ title: 'Сбросить демо-данные?', text: 'Все изменения в демо удалятся, появится исходная кофейня.', ok: 'Сбросить', danger: true }).then(function (y) {
            if (!y) return;
            Api.resetDemo();
            location.reload();
          });
        }
        var unlock = e.target.closest('[data-reset-locks]');
        if (unlock) resetLocksModal(unlock);
      });
      box.addEventListener('input', function (e) {
        if (e.target.name === 'geoLat' || e.target.name === 'geoLng') updateMapLink();
        if (e.target.getAttribute('aria-invalid')) Ui.fieldError(e.target, '');
      });
      box.addEventListener('change', function (e) {
        if (e.target.name === 'tzOffset') $('#setTzHint', el).textContent = tzHint(e.target.value);
      });
    }
    return { render: render };
  })());

  /* ---------- Редактор отметки (нужен табелю и главной) ---------- */
  function entryEditor(entry, preset, onSaved) {
    var isNew = !entry;
    var t = tz();
    var e = entry || { staffId: preset && preset.staffId || '', date: preset && preset.date || state.today, inAt: '', outAt: '', note: '' };
    var inTime = e.inAt ? Ui.timeOf(e.inAt, t) : (preset && preset.start) || '';
    var outTime = e.outAt ? Ui.timeOf(e.outAt, t) : (preset && preset.end) || '';
    var staffOptions = state.staff.filter(function (s) { return s.active === '1' || s.id === e.staffId; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
    // Сотрудника нет в state.staff (добавлен с другого устройства) — оставляем его в списке, иначе отметка уйдёт первому в списке
    if (e.staffId && !staffById(e.staffId)) staffOptions.unshift(staffOf(e.staffId, e.staffName));
    var meta = '';
    if (!isNew) {
      meta = '<p class="muted" style="font-size:13px">' + (e.source === 'worker' ? 'Отметил сам сотрудник' : 'Добавлено администратором') + (e.edited === '1' && e.source === 'worker' ? ', потом исправлено' : '') +
        (e.inGeo ? ' · <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=' + esc(e.inGeo.split(',')[0]) + '&mlon=' + esc(e.inGeo.split(',')[1]) + '#map=18/' + esc(e.inGeo.split(',')[0]) + '/' + esc(e.inGeo.split(',')[1]) + '">где отметился</a>' : '') + '</p>';
    }
    var m = Ui.modal({
      title: isNew ? 'Новая отметка' : 'Отметка',
      sub: isNew ? 'Если сотрудник забыл отметиться — внесите время вручную.' : '',
      body: '<form id="entryForm" style="display:grid;gap:14px" novalidate>' +
        '<label class="field"><span>Сотрудник</span><select class="input select" name="staffId" required>' + staffOptions.map(function (s) { return '<option value="' + esc(s.id) + '"' + (s.id === e.staffId ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select></label>' +
        '<div class="grid3"><label class="field"><span>Дата</span><input class="input" type="date" name="date" value="' + esc(e.date) + '" max="' + esc(state.today) + '" required></label>' +
        '<label class="field"><span>Пришёл</span><input class="input" type="time" name="inTime" value="' + esc(inTime) + '" required></label>' +
        '<label class="field"><span>Ушёл</span><input class="input" type="time" name="outTime" value="' + esc(outTime) + '"></label></div>' +
        '<label class="field"><span>Заметка</span><input class="input" name="note" maxlength="200" value="' + esc(e.note || '') + '" placeholder="Например: забыл отметиться"></label>' + meta +
        '<p class="login__error" id="entryErr" role="alert" style="text-align:left"></p></form>',
      foot: (isNew ? '' : '<button class="btn btn--danger" type="button" data-del>' + icon('trash') + 'Удалить</button>') + '<span class="spacer"></span><button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="entryForm" id="entrySave">Сохранить</button>'
    });
    var form = m.el.querySelector('#entryForm');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var payload = { id: isNew ? undefined : e.id, staffId: form.staffId.value, date: form.date.value, inTime: form.inTime.value, outTime: form.outTime.value, note: form.note.value };
      if (!payload.inTime) { m.el.querySelector('#entryErr').textContent = 'Укажите время прихода'; return; }
      Ui.busy(m.el.querySelector('#entrySave'), Api.call('saveEntry', { entry: payload }), 'Сохраняем…').then(function (d) {
        m.close(); Ui.toast('Отметка сохранена'); if (onSaved) onSaved(d.entry, false);
      }).catch(function (x) { m.el.querySelector('#entryErr').textContent = x.message; });
    });
    var del = m.el.querySelector('[data-del]');
    if (del) del.addEventListener('click', function () {
      Ui.confirm({ title: 'Удалить отметку?', text: 'Часы за этот день пересчитаются.', ok: 'Удалить', danger: true }).then(function (y) {
        if (!y) return;
        Api.call('deleteEntry', { id: e.id }).then(function () { m.close(); Ui.toast('Отметка удалена'); if (onSaved) onSaved(e, true); }).catch(Ui.error);
      });
    });
  }

  return {
    mount: mount, unmount: unmount, register: register, go: go, state: state,
    staffById: staffById, staffOf: staffOf, activeStaff: activeStaff, tz: tz, cur: cur, who: who, head: head, upsert: upsert,
    teams: teams, teamOf: teamOf, teamFilter: teamFilter, teamFilterName: teamFilterName, inTeam: inTeam, teamSelect: teamSelect, bindTeamSelect: bindTeamSelect, groupByTeam: groupByTeam,
    entryEditor: entryEditor
  };
})();
