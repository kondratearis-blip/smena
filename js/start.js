/* «Смена» — стартовая страница: вход сотрудника (код компании + свой код) и администратора, «Создать кабинет»,
   «Забыли пароль?», демо, мастер своей Google-таблицы, сцены GSAP. */
var Start = (function () {
  'use strict';
  var esc = Ui.esc, icon = Ui.icon, $ = Ui.$, $$ = Ui.$$;
  var pin = '';
  var busyLogin = false;
  var timers = [];
  var observers = [];
  var bizSeq = 0;        // номер последней проверки кода компании: ответ на устаревшую отбрасываем
  var bizAuto = null;    // таймер автопроверки, когда код компании набран полностью
  var demoShown = false;
  var LOGIN_RE = /^[a-zа-яё0-9._@-]{3,32}$/;
  var HEAD_SUB = 'график · часы · зарплата';
  // Часовые пояса окна «Создать кабинет»: [минуты от UTC, город, пояс браузера]
  var TZ = [
    [360, 'Бишкек', 'Asia/Bishkek'], [300, 'Алматы', 'Asia/Almaty'], [300, 'Ташкент', 'Asia/Tashkent'], [300, 'Душанбе', 'Asia/Dushanbe'],
    [180, 'Москва', 'Europe/Moscow'], [420, 'Новосибирск', 'Asia/Novosibirsk'], [600, 'Владивосток', 'Asia/Vladivostok'],
    [120, 'Киев', 'Europe/Kyiv|Europe/Kiev'], [180, 'Минск', 'Europe/Minsk'], [240, 'Баку', 'Asia/Baku'], [240, 'Тбилиси', 'Asia/Tbilisi'], [240, 'Ереван', 'Asia/Yerevan']
  ];

  function isGoogle() { return Api.mode() === 'google'; }
  function browserZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
  }
  function browserOffset() { return -new Date().getTimezoneOffset(); }
  // Сдвиг пояса zone прямо сейчас, в минутах от UTC; null — браузер такого пояса не знает
  function zoneOffsetNow(zone) {
    try {
      var now = new Date(), parts = {};
      new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
        .formatToParts(now).forEach(function (p) { parts[p.type] = p.value; });
      var asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
      var off = Math.round((asUtc - (now.getTime() - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds())) / 60000);
      return isFinite(off) ? off : null;
    } catch (e) { return null; }
  }
  // Киев переводит часы (конец марта — UTC+3, конец октября — UTC+2), а ядро хранит постоянный сдвиг.
  // Поэтому в списке — сдвиг на сегодня: по часам браузера, если он сам в Киеве, иначе через Intl; запасной вариант — +2
  var KYIV = ['Europe/Kyiv', 'Europe/Kiev'];
  function kyivOffset() {
    if (KYIV.indexOf(browserZone()) >= 0) return browserOffset();
    for (var i = 0; i < KYIV.length; i++) { var o = zoneOffsetNow(KYIV[i]); if (o !== null) return o; }
    return 120;
  }
  function tzList() {
    var k = kyivOffset();
    return TZ.map(function (t) { return t[1] === 'Киев' ? [k, t[1], t[2], k === 180 ? 'летнее время' : k === 120 ? 'зимнее время' : ''] : t; });
  }
  function remember(role) { try { localStorage.setItem('smena.lastRole', role); } catch (e) { /* без памяти */ } }
  function stripHash() { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* file:// */ } }

  function init() {
    $('#themeSlot').innerHTML = Ui.themeButton();
    setupTabs();
    setupKeypad();
    setupAdminForm();
    setupBiz();
    setupFaq();
    renderMode();
    renderBiz();
    deferDemo();
    buildHeroGrid();
    buildMockGrid();
    phoneScene();
    document.addEventListener('click', onClick);
    window.addEventListener('hashchange', onHashChange);
    // Ссылка …/#create открывает окно «Создать кабинет» (так же возвращаемся из демо и после отключения таблицы)
    if (location.hash === '#create') {
      stripHash();
      setTimeout(openRegister, Ui.reduced() ? 0 : 350);
    }
  }

  // Ссылку #b= (компания) или #c= (таблица) вставили в уже открытую вкладку: страница не перезагружается сама,
  // поэтому перечитываем её — ссылку разберёт Api при загрузке (с вопросом, если устройство уже к чему-то привязано)
  function onHashChange() {
    if (!$('#start') || $('#start').hidden) return;
    if (/[#&](b|c)=/.test(location.hash)) { location.reload(); return; }
    if (location.hash === '#create') { stripHash(); openRegister(); }
  }

  function onClick(e) {
    var a = e.target.closest('[data-action]');
    if (!a || !$('#start') || $('#start').hidden) return;
    var act = a.getAttribute('data-action');
    if (act === 'connect') openConnect();
    if (act === 'theme') Ui.toggleTheme();
    if (act === 'register') openRegister();
    if (act === 'recover') openRecover();
    if (act === 'try-admin') {
      selectTab('admin');
      if (window.MotionKit && MotionKit.scrollTo) MotionKit.scrollTo('#top');
      else window.scrollTo({ top: 0, behavior: Ui.reduced() ? 'auto' : 'smooth' });
      // demo / demo123 откроют демо, если устройство не подключено к таблице
      if (!isGoogle()) { var h = Api.demoHints(); $('#adminLogin').value = h.login; $('#adminPass').value = h.password; }
      setTimeout(function () { $('#adminSubmit').focus(); }, 500);
    }
  }

  /* ---------- Вкладки ---------- */
  function selectTab(which) {
    var isAdmin = which === 'admin';
    $('#tabWorker').setAttribute('aria-selected', String(!isAdmin));
    $('#tabAdmin').setAttribute('aria-selected', String(isAdmin));
    $('#tabWorker').tabIndex = isAdmin ? -1 : 0;
    $('#tabAdmin').tabIndex = isAdmin ? 0 : -1;
    $('#paneWorker').hidden = isAdmin;
    $('#paneAdmin').hidden = !isAdmin;
    // До первого показа демо создаётся в свободную минуту (deferDemo) — уже с нужной вкладкой
    if (demoShown) renderDemo();
    Ui.animIn(isAdmin ? $$('#paneAdmin > *:not([hidden])') : $$('#paneWorker > *:not([hidden])'), { y: 10, duration: .45, stagger: .03 });
  }
  function setupTabs() {
    $('#tabWorker').addEventListener('click', function () { selectTab('worker'); });
    $('#tabAdmin').addEventListener('click', function () { selectTab('admin'); setTimeout(function () { ($('#adminLogin').value ? $('#adminPass') : $('#adminLogin')).focus(); }, 60); });
    $('.login__tabs').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var next = $('#tabWorker').getAttribute('aria-selected') === 'true' ? 'admin' : 'worker';
      selectTab(next);
      (next === 'admin' ? $('#tabAdmin') : $('#tabWorker')).focus();
    });
    try { if (localStorage.getItem('smena.lastRole') === 'admin') selectTab('admin'); } catch (e) { /* без памяти */ }
  }

  /* ---------- Код компании (облако) ---------- */
  // Полный и верный код: bizLabel ставит дефис только верному коду из 6 символов
  function looksLikeBiz(raw) { return /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(Api.bizLabel(raw)); }

  function setupBiz() {
    var input = $('#bizCode');
    $('#bizForm').addEventListener('submit', function (e) {
      e.preventDefault();
      checkBiz(input.value, true);
    });
    input.addEventListener('input', function () {
      Ui.fieldError(input, '');
      clearTimeout(bizAuto);
      // Набрали код полностью — проверяем сами, без кнопки (удобно на телефоне)
      if (looksLikeBiz(input.value)) bizAuto = setTimeout(function () { checkBiz(input.value, false); }, 500);
    });
    $('#bizChange').addEventListener('click', function () {
      bizSeq++;
      Api.forgetBiz();
      $('#bizName').textContent = HEAD_SUB;
      showBizField('', '');
      input.focus();
    });
  }

  function renderBiz() {
    var box = $('#bizBox');
    if (isGoogle()) { box.hidden = true; return; }
    box.hidden = false;
    var code = Api.biz();
    if (!code) { showBizField('', ''); return; }
    showBizPlate('Проверяем компанию…', 'Код ' + Api.bizLabel(code), 'checking');
    verifyBiz(code, false);
  }

  function showBizField(value, error) {
    $('#bizForm').hidden = false;
    $('#bizPlate').hidden = true;
    var input = $('#bizCode');
    if (value !== undefined) input.value = value;
    Ui.fieldError(input, error || '');
    if (error) Ui.shake(input);
  }
  function showBizPlate(name, sub, kind) {
    var plate = $('#bizPlate'), wasHidden = plate.hidden;
    $('#bizForm').hidden = true;
    plate.hidden = false;
    plate.setAttribute('data-state', kind || 'ok');
    $('#bizPlateName').textContent = name;
    $('#bizPlateSub').textContent = sub;
    if (wasHidden) Ui.animIn([plate], { y: 8, duration: .45 });
  }

  // Код из поля: формат проверяет Api.setBiz, компанию — сервер (действие info)
  function checkBiz(raw, explicit) {
    var input = $('#bizCode');
    clearTimeout(bizAuto);
    if (!String(raw || '').trim()) {
      if (explicit) { Ui.fieldError(input, 'Введите код компании — 6 символов, например K7M-2QD'); Ui.shake(input); input.focus(); }
      return;
    }
    var code;
    try { code = Api.setBiz(raw); } catch (e) {
      if (explicit) { Ui.fieldError(input, e.message); Ui.shake(input); input.focus(); }
      return;
    }
    Ui.fieldError(input, '');
    // Поле сейчас спрячется — фокус переводим на плашку компании, если он был в поле (иначе он «потеряется» в body)
    Ui.busy($('#bizSubmit'), verifyBiz(code, explicit || document.activeElement === input), 'Проверяем…');
  }

  function verifyBiz(code, fromField) {
    var my = ++bizSeq;
    return Api.call('info').then(function (info) {
      if (my !== bizSeq) return;
      showBizPlate(info.businessName || 'Компания ' + Api.bizLabel(code), 'Код компании ' + Api.bizLabel(code), 'ok');
      $('#bizName').textContent = info.businessName || HEAD_SUB;
      afterBiz(fromField);
    }).catch(function (e) {
      if (my !== bizSeq) return;
      if (e.code === 'nobiz') {
        // Компании с таким кодом нет (или кабинет удалили) — забываем код и просим проверить
        Api.forgetBiz();
        showBizField(Api.bizLabel(code), e.message || 'Компания не найдена. Проверьте код компании.');
        if (fromField) $('#bizCode').focus();
        return;
      }
      if (e.code === 'quota') {
        // Исчерпан дневной лимит сервиса: это не обрыв связи. Код оставляем, текст сервера — как есть, сами не повторяем
        showBizPlate('Компания ' + Api.bizLabel(code), e.message, 'offline');
        afterBiz(fromField, true);
        return;
      }
      // Нет связи или сервер не ответил: формат кода верный — оставляем, название покажем, когда появится связь
      showBizPlate('Компания ' + Api.bizLabel(code), 'Нет связи с сервером — проверим при входе', 'offline');
      afterBiz(fromField);
    });
  }
  function afterBiz(fromField, noLogin) {
    if (fromField) {
      // Плашка только что проявляется (autoAlpha: 0 → visibility: hidden), а скрытый элемент фокус не берёт —
      // открываем видимость сразу, прозрачность GSAP доиграет сам
      var plate = $('#bizPlate');
      if (plate.style.visibility === 'hidden') plate.style.visibility = 'inherit';
      try { plate.focus(); } catch (e) { /* нет фокуса */ }
    }
    // Сотрудник уже набрал свой код, а компании не было — входим сразу
    if (!noLogin && pin.length === 6 && !busyLogin) submitPin(false);
  }

  /* ---------- Код сотрудника ---------- */
  function renderPin(error) {
    var cells = $$('#pinCells .pin__cell');
    cells.forEach(function (c, i) {
      c.textContent = pin[i] || '';
      c.classList.toggle('is-filled', i < pin.length);
      c.classList.toggle('is-next', i === pin.length && !error);
    });
    $('#pinCells').classList.toggle('is-error', !!error);
    $('#pinStatus').textContent = 'Введено ' + pin.length + ' ' + Ui.plural(pin.length, 'цифра', 'цифры', 'цифр') + ' из 6';
  }
  function press(d) {
    if (busyLogin) return;
    $('#pinError').textContent = '';
    var added = false;
    if (d === 'back') pin = pin.slice(0, -1);
    else if (d === 'clear') pin = '';
    else if (/^\d$/.test(d) && pin.length < 6) {
      pin += d;
      added = true;
      Ui.pop($$('#pinCells .pin__cell')[pin.length - 1]);
    }
    renderPin();
    // Отправляем, только когда эта цифра стала шестой: иначе нажатие после ошибки повторно шлёт старый код
    if (added && pin.length === 6) submitPin(false);
  }
  function setupKeypad() {
    renderPin();
    $('#keypad').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-d]');
      if (b) press(b.getAttribute('data-d'));
    });
    document.addEventListener('keydown', function (e) {
      if ($('#start').hidden || $('#paneWorker').hidden || document.querySelector('.modal')) return;
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (/^\d$/.test(e.key)) { press(e.key); e.preventDefault(); }
      else if (e.key === 'Backspace') { press('back'); e.preventDefault(); }
      else if (e.key === 'Escape') press('clear');
    });
  }
  function submitPin(demo) {
    // В облаке без кода компании код сотрудника не проверить: цифры держим и просим код компании
    if (!demo && !isGoogle() && !Api.biz()) {
      var input = $('#bizCode');
      if (input.value.trim()) { checkBiz(input.value, true); return; }
      Ui.fieldError(input, 'Сначала введите код компании — его даёт администратор');
      Ui.shake(input);
      input.focus();
      return;
    }
    busyLogin = true;
    $('#pinCells').style.opacity = '.55';
    $('#pinCells').setAttribute('aria-busy', 'true');
    Api.loginWorker(pin, demo ? { demo: true } : undefined).then(function (data) {
      remember('worker');
      App.enter(data);
    }).catch(function (e) {
      pin = '';
      if (e.code === 'nobiz' && !demo) {
        // Кабинет компании удалён или код неверный — возвращаем поле кода компании
        Api.forgetBiz();
        $('#bizName').textContent = HEAD_SUB;
        renderPin();
        showBizField('', e.message);
        $('#bizCode').focus();
        return;
      }
      renderPin(true);
      Ui.shake($('#pinCells'));
      $('#pinError').textContent = e.message;
      // Неверный код сразу забываем; красные клетки гаснут сами, если сотрудник ещё не начал набирать новый
      setTimeout(function () { if (!pin) renderPin(); }, 700);
    }).finally(function () {
      busyLogin = false;
      $('#pinCells').style.opacity = '';
      $('#pinCells').removeAttribute('aria-busy');
    });
  }

  /* ---------- Пароль администратора ---------- */
  function bindEye(btn, input) {
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
    });
  }
  function eyeButton(id) {
    return '<button type="button" class="btn btn--ghost btn--icon" id="' + id + '" aria-label="Показать пароль" aria-pressed="false">' + icon('eye') + '</button>';
  }
  function setupAdminForm() {
    bindEye($('#passEye'), $('#adminPass'));
    var form = $('#adminForm');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var loginEl = $('#adminLogin'), passEl = $('#adminPass');
      var login = loginEl.value.trim(), pass = passEl.value;
      Ui.clearErrors(form);
      $('#adminError').textContent = '';
      if (login.length < 3) { Ui.fieldError(loginEl, 'Введите логин — не короче 3 символов'); Ui.shake(loginEl); loginEl.focus(); return; }
      if (pass.length < 6) { Ui.fieldError(passEl, 'Пароль — не короче 6 символов'); Ui.shake(passEl); passEl.focus(); return; }
      Ui.busy($('#adminSubmit'), Api.loginAdmin(login, pass), 'Входим…').then(function (data) {
        remember('admin');
        passEl.value = '';
        App.enter(data);
      }).catch(function (err) {
        // «Неверный логин или пароль» — одной строкой под формой: не подсказываем, что из двух неверно.
        // Пауза на много часов (суточный лимит): восстановление пароля кодом снимает её сразу
        var longWait = !isGoogle() && (err.code === 'throttle' || err.code === 'limit') && /через ~\d+ ч/.test(err.message || '');
        $('#adminError').textContent = err.message + (longWait ? ' Если сохранили код восстановления — нажмите «Забыли пароль?».' : '');
        if (err.code === 'password') { passEl.setAttribute('aria-invalid', 'true'); passEl.select(); passEl.focus(); }
        else Ui.refocus($('#adminSubmit'));
        Ui.shake(err.code === 'password' ? passEl : $('#adminSubmit'));
      });
    });
    form.addEventListener('input', function (e) { if (e.target.getAttribute('aria-invalid')) Ui.fieldError(e.target, ''); });
  }

  /* ---------- Режим и демо ---------- */
  function renderMode() {
    var label = $('#modeLabel');
    var google = isGoogle();
    $('#adminLinks').hidden = google;
    $('#connectLink').textContent = google ? 'Подключение таблицы' : 'Своя Google-таблица';
    if (!google) return;
    // Короткий ID скрипта рядом с меткой: видно, к какой именно таблице подключено устройство
    var id = Api.scriptId();
    var idTag = id ? ' <span class="muted tnum" title="ID скрипта Apps Script, к которому подключено устройство">скрипт ' + esc(id) + '</span>' : '';
    label.innerHTML = '<span class="badge badge--green"><span class="dot"></span>Google-таблица</span>' + idTag;
    $('#adminSub').textContent = 'Логин и пароль показывает функция setup в Apps Script. Забыли пароль — запустите resetPassword.';
    Api.call('info').then(function (info) {
      $('#bizName').textContent = info.businessName;
      label.innerHTML = '<span class="badge badge--green"><span class="dot"></span>' + esc(info.businessName) + '</span>' + idTag;
    }).catch(function () {
      label.innerHTML = '<span class="badge badge--red">Нет связи с таблицей</span>' + idTag;
    });
  }

  // Демо-данные создаются при первом показе (~50 мс на компьютере) — откладываем до свободной минуты, чтобы не тормозить первый экран
  function deferDemo() {
    if (isGoogle()) return;
    var run = function () { if (!demoShown && !$('#start').hidden) renderDemo(); };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1500 });
    else setTimeout(run, 300);
  }
  function renderDemo() {
    var box = $('#demoBox');
    // Пока подключена таблица, демо не открыть: вход demo уйдёт в таблицу
    if (isGoogle()) { box.hidden = true; return; }
    var hints;
    try { hints = Api.demoHints(); } catch (e) { box.hidden = true; return; }
    var first = !demoShown;
    demoShown = true;
    box.hidden = false;
    if (!$('#paneAdmin').hidden) {
      box.innerHTML = '<div class="demo__title">' + icon('key') + 'Попробовать демо: кофейня с готовыми данными</div>' +
        '<div class="demo__list"><button class="demo__chip" type="button" data-fill-pass><i style="--c:var(--accent)"></i>Войти как <b>' + esc(hints.login) + '</b> / <b>' + esc(hints.password) + '</b></button></div>';
      box.querySelector('[data-fill-pass]').addEventListener('click', function () {
        $('#adminLogin').value = hints.login;
        $('#adminPass').value = hints.password;
        if ($('#adminForm').requestSubmit) $('#adminForm').requestSubmit(); else $('#adminSubmit').click();
      });
    } else {
      box.innerHTML = '<div class="demo__title">' + icon('users') + 'Попробовать демо: нажмите на сотрудника — код подставится</div><div class="demo__list">' +
        hints.staff.map(function (s) {
          return '<button class="demo__chip" type="button" data-pin="' + esc(s.pin) + '" style="--c:' + esc(s.color) + '" aria-label="Демо: войти как ' + esc(s.name.split(' ')[0]) + ', код ' + esc(s.pin) + '"><i></i>' + esc(s.name.split(' ')[0]) + ' <b>' + esc(s.pin) + '</b></button>';
        }).join('') + '</div>';
      $$('[data-pin]', box).forEach(function (b) {
        b.addEventListener('click', function () { demoPin(b.getAttribute('data-pin')); });
      });
    }
    if (first) Ui.animIn($$('.demo__chip', box), { y: 8, duration: .45, stagger: .03 });
  }
  // Демо-сотрудник: цифры «впечатываются» в клетки, вход — в демо в браузере
  function demoPin(code) {
    if (busyLogin) return;
    busyLogin = true;
    pin = '';
    $('#pinError').textContent = '';
    renderPin();
    var step = Ui.reduced() ? 0 : 55;
    code.split('').forEach(function (d, i) {
      setTimeout(function () {
        pin += d;
        renderPin();
        Ui.pop($$('#pinCells .pin__cell')[pin.length - 1]);
        if (pin.length === 6) { busyLogin = false; submitPin(true); }
      }, i * step);
    });
  }

  /* ---------- Ответы сервера → ошибки у полей ---------- */
  // pick(err) возвращает поле, к которому относится ошибка, или null — тогда текст идёт в общую строку формы.
  // fallback — куда вернуть фокус, если он выпал из окна (кнопка была выключена на время запроса)
  function showServerError(err, general, pick, fallback) {
    var input = pick ? pick(err) : null;
    if (input) {
      Ui.fieldError(input, err.message);
      Ui.shake(input);
      input.focus();
      return;
    }
    general.textContent = err.message || 'Что-то пошло не так. Попробуйте ещё раз.';
    Ui.refocus(fallback);
  }
  // linked — поля, ошибку которых снимаем вместе («неверный логин или код» относится к обоим)
  function liveClear(form, linked) {
    form.addEventListener('input', function (e) {
      if (!e.target.getAttribute || !e.target.getAttribute('aria-invalid')) return;
      var group = linked && linked.indexOf(e.target) >= 0 ? linked : [e.target];
      group.forEach(function (x) { Ui.fieldError(x, ''); });
    });
  }
  // Окно закрыли, пока шёл запрос (Escape, «Отмена»): onClose уже отработал, поэтому следующий шаг запускаем сами.
  // run — одноразовый: окно, закрывающееся с анимацией, не покажет код восстановления дважды.
  function once(fn) { var done = false; return function () { if (done) return; done = true; fn(); }; }
  function thenShow(m, step) {
    if (m.el.parentNode) m.close(); else step();
  }
  function firstBad(list) {
    list.forEach(function (x) { Ui.fieldError(x[0], x[1]); });
    if (list.length) { Ui.shake(list[0][0]); list[0][0].focus(); }
    return list.length > 0;
  }
  function passwordProblems(passEl, pass2El) {
    var p = passEl.value, out = [];
    if (p.length < 6) out.push([passEl, 'Пароль — не короче 6 символов']);
    else if (p.length > 128) out.push([passEl, 'Пароль — не длиннее 128 символов']);
    else if (pass2El && p !== pass2El.value) out.push([pass2El, 'Пароли не совпадают']);
    return out;
  }

  /* ---------- Создать кабинет ---------- */
  // Сами выбираем только пояс с тем же сдвигом, что сейчас у часов браузера: иначе смены и опоздания уехали бы на час
  function guessTz(list) {
    var zone = browserZone(), off = browserOffset(), i;
    for (i = 0; i < list.length; i++) if (zone && list[i][2].split('|').indexOf(zone) >= 0 && list[i][0] === off) return i;
    for (i = 0; i < list.length; i++) if (list[i][0] === off) return i;
    return 0; // Бишкек
  }
  var TZ_HINT = 'По нему считаются смены и опоздания. Поменять можно в «Настройках».';
  var KYIV_HINT = 'Киев переводит часы в конце марта и в конце октября — тогда поменяйте пояс в «Настройках», сам он не переключится.';
  function tzLabel(min) { return 'UTC' + (min >= 0 ? '+' : '−') + Math.abs(min / 60); }

  function openRegister() {
    if (isGoogle()) return googleBusyModal();
    var zones = tzList();
    var tzIdx = guessTz(zones);
    var next = null;
    var m = Ui.modal({
      title: 'Создать кабинет',
      sub: 'Бесплатно. Без Google и Excel — только название, логин и пароль.',
      body: '<form id="regForm" class="form-stack" novalidate>' +
        '<div class="field"><label for="regName">Название бизнеса</label><input class="input" id="regName" name="businessName" maxlength="60" autocomplete="organization" placeholder="Например, Кофейня «Арча»" required></div>' +
        '<div class="field"><label for="regLogin">Логин</label><input class="input" id="regLogin" name="login" maxlength="32" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required aria-describedby="regLoginHint">' +
        '<small id="regLoginHint">По нему входите с любого устройства. От 3 до 32 символов: буквы, цифры, точка, дефис, _ или @</small></div>' +
        '<div class="grid2">' +
        '<div class="field"><label for="regPass">Пароль</label><span class="pass"><input class="input" type="password" id="regPass" name="password" maxlength="128" autocomplete="new-password" required aria-describedby="regPassHint">' + eyeButton('regEye') + '</span><small id="regPassHint">Не короче 6 символов</small></div>' +
        '<div class="field"><label for="regPass2">Повторите пароль</label><input class="input" type="password" id="regPass2" name="password2" maxlength="128" autocomplete="new-password" required></div>' +
        '</div>' +
        '<div class="field"><label for="regTz">Часовой пояс</label><select class="input select" id="regTz" name="tz" aria-describedby="regTzHint">' +
        zones.map(function (t, i) { return '<option value="' + i + '"' + (i === tzIdx ? ' selected' : '') + '>' + esc(t[1]) + ' (' + tzLabel(t[0]) + (t[3] ? ', ' + t[3] : '') + ')</option>'; }).join('') +
        '</select><small id="regTzHint">' + (zones[tzIdx][3] ? KYIV_HINT : TZ_HINT) + '</small></div>' +
        '<p class="form-error" id="regError" role="alert"></p>' +
        '</form>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="regForm" id="regSubmit">Создать кабинет</button>',
      onClose: function () { if (next) next(); }
    });
    var el = m.el, form = el.querySelector('#regForm');
    var nameEl = el.querySelector('#regName'), loginEl = el.querySelector('#regLogin');
    var passEl = el.querySelector('#regPass'), pass2El = el.querySelector('#regPass2'), tzEl = el.querySelector('#regTz');
    var general = el.querySelector('#regError');
    bindEye(el.querySelector('#regEye'), passEl);
    liveClear(form);
    tzEl.addEventListener('change', function () {
      var t = zones[+tzEl.value];
      el.querySelector('#regTzHint').textContent = t && t[3] ? KYIV_HINT : TZ_HINT;
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      Ui.clearErrors(form);
      general.textContent = '';
      var name = nameEl.value.trim().replace(/\s+/g, ' ');
      var login = loginEl.value.trim().toLowerCase();
      var bad = [];
      if (name.length < 2) bad.push([nameEl, 'Название — от 2 до 60 символов']);
      if (login.length < 3) bad.push([loginEl, 'Логин — не короче 3 символов']);
      else if (!LOGIN_RE.test(login)) bad.push([loginEl, 'В логине можно буквы, цифры, точку, дефис, _ и @ — без пробелов']);
      bad = bad.concat(passwordProblems(passEl, pass2El));
      if (firstBad(bad)) return;
      var tz = zones[+tzEl.value] || zones[0];
      var submit = el.querySelector('#regSubmit');
      Ui.busy(submit, Api.register({ businessName: name, login: login, password: passEl.value, tzOffset: tz[0] }), 'Создаём кабинет…').then(function (data) {
        // Кабинет уже создан и вход сохранён: код показываем, даже если окно успели закрыть во время запроса
        next = once(function () {
          recoveryCodeModal(data.recoveryCode, {
            title: 'Кабинет создан',
            sub: (data.businessName || name) + ' — всё готово. Осталось сохранить код восстановления: он нужен, если забудете пароль. Показываем один раз.',
            biz: data.biz, login: data.adminLogin || login, businessName: data.businessName || name,
            ok: 'Перейти в кабинет',
            onDone: function () { remember('admin'); App.enter(data); }
          });
        });
        passEl.value = '';
        pass2El.value = '';
        thenShow(m, next);
      }).catch(function (err) {
        showServerError(err, general, function (x) {
          if (x.code === 'taken') return loginEl;
          if (x.code !== 'bad') return null;
          var msg = String(x.message || '');
          if (/назван/i.test(msg)) return nameEl;
          if (/логин/i.test(msg)) return loginEl;
          if (/парол/i.test(msg)) return passEl;
          if (/пояс/i.test(msg)) return tzEl;
          return null;
        }, submit);
      });
    });
    return m;
  }

  // Устройство работает с Google-таблицей: кабинет в облаке создаётся только после её отключения
  function googleBusyModal() {
    var m = Ui.modal({
      title: 'Создать кабинет в облаке',
      sub: 'Это устройство сейчас работает с Google-таблицей' + (Api.scriptId() ? ' (скрипт ' + esc(Api.scriptId()) + ')' : '') + '.',
      body: '<div class="alert">' + icon('sheet') + '<div>Кабинет в облаке «Смены» — отдельный: данные из таблицы туда не переносятся. Чтобы создать его, отключите таблицу на этом устройстве. Сама таблица и данные в ней останутся.</div></div>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--danger" type="button" data-unplug>Отключить таблицу</button>'
    });
    m.el.querySelector('[data-unplug]').addEventListener('click', function () {
      Api.disconnect();
      try { history.replaceState(null, '', location.pathname + location.search + '#create'); } catch (e) { /* file:// */ }
      location.reload();
    });
    return m;
  }

  /* ---------- Код восстановления: показать один раз ---------- */
  // opts: title, sub, ok (текст кнопки), onDone, biz, login, businessName (для файла с кодом)
  function recoveryCodeModal(code, opts) {
    opts = opts || {};
    code = String(code || '');
    var m = Ui.modal({
      title: opts.title || 'Код восстановления',
      sub: esc(opts.sub || 'Он нужен, если забудете пароль. Показываем один раз.'),
      body: '<div class="rcode"><span class="rcode__label">Код восстановления</span><span class="rcode__value tnum" id="rcValue">' + esc(code) + '</span></div>' +
        '<div class="row rcode__tools"><button class="btn btn--sm" type="button" data-rc-copy autofocus>' + icon('copy') + 'Скопировать</button>' +
        '<button class="btn btn--sm" type="button" data-rc-save>' + icon('download') + 'Скачать файлом</button></div>' +
        '<p class="muted rcode__note">Запишите код или сохраните в заметках телефона. Почту мы не спрашиваем, поэтому без кода пароль не восстановить. Новый код можно выпустить в «Настройках», пока вы помните пароль.</p>' +
        '<label class="check"><input type="checkbox" id="rcAck"><span>Я сохранил код</span></label>',
      foot: '<button class="btn btn--primary" type="button" id="rcDone" disabled>' + esc(opts.ok || 'Готово') + '</button>',
      onClose: function () {
        window.removeEventListener('beforeunload', guard);
        if (opts.onDone) opts.onDone();
      }
    });
    var el = m.el;
    var ack = el.querySelector('#rcAck'), done = el.querySelector('#rcDone');
    // Окно нельзя закрыть мимо кнопки: без отметки «Я сохранил код» легко потерять код навсегда.
    // Escape и клик мимо окна не закрывают его, а подсвечивают отметку и ставят на неё фокус.
    var remind = function () { Ui.shake(ack.parentNode); try { ack.focus(); } catch (e) { /* нет фокуса */ } };
    var x = el.querySelector('.modal__head [data-close]');
    if (x) x.remove();
    var backdrop = el.querySelector('.modal__backdrop');
    if (backdrop) {
      backdrop.removeAttribute('data-close');
      backdrop.addEventListener('click', remind);
    }
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      remind();
    }, true);
    // Перезагрузка или закрытие вкладки, пока код не сохранён, — браузер переспросит
    function guard(e) { if (ack.checked) return; e.preventDefault(); e.returnValue = ''; return ''; }
    window.addEventListener('beforeunload', guard);
    ack.addEventListener('change', function () {
      done.disabled = !ack.checked;
      if (ack.checked) Ui.pop(done);
    });
    done.addEventListener('click', function () { if (ack.checked) m.close(); });
    el.querySelector('[data-rc-copy]').addEventListener('click', function () { Ui.copy(code); });
    el.querySelector('[data-rc-save]').addEventListener('click', function () {
      var site = location.origin && location.origin !== 'null' ? location.origin + location.pathname : '';
      var lines = ['«Смена» — код восстановления пароля', ''];
      if (opts.businessName) lines.push('Компания: ' + opts.businessName + (opts.biz ? ' (код компании ' + Api.bizLabel(opts.biz) + ')' : ''));
      if (opts.login) lines.push('Логин: ' + opts.login);
      lines.push('Код восстановления: ' + code, '');
      lines.push('Забыли пароль: на экране входа «Я администратор» → «Забыли пароль?».');
      if (site) lines.push('Сайт: ' + site);
      Ui.download('smena-recovery' + (opts.biz ? '-' + opts.biz : '') + '.txt', '﻿' + lines.join('\r\n'), 'text/plain;charset=utf-8');
    });
    Ui.pop(el.querySelector('.rcode__value'));
    return m;
  }

  /* ---------- Забыли пароль? ---------- */
  function openRecover() {
    if (isGoogle()) { Ui.toast('Пароль от Google-таблицы восстанавливает функция resetPassword в Apps Script', 'error'); return; }
    var next = null;
    var knownLogin = $('#adminLogin').value.trim();
    var m = Ui.modal({
      title: 'Восстановить пароль',
      sub: 'Понадобится код восстановления — его показали при создании кабинета.',
      body: '<form id="recForm" class="form-stack" novalidate>' +
        '<div class="field"><label for="recLogin">Логин</label><input class="input" id="recLogin" name="login" maxlength="32" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" value="' + esc(knownLogin) + '" required></div>' +
        // Логин уже введён на экране входа — фокус сразу на код
        '<div class="field"><label for="recCode">Код восстановления</label><input class="input rcode-input" id="recCode" name="code" maxlength="20" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="ABCD-EFGH-JKMN" required aria-describedby="recCodeHint"' + (knownLogin ? ' autofocus' : '') + '><small id="recCodeHint">12 букв и цифр, дефисы можно не ставить</small></div>' +
        '<p class="muted form-note">Нет кода? Без него пароль не восстановить — почту мы не спрашиваем. Если на другом устройстве вы ещё не вышли из кабинета, выпустите там новый код: «Настройки» → «Новый код восстановления».</p>' +
        '<div class="grid2">' +
        '<div class="field"><label for="recPass">Новый пароль</label><span class="pass"><input class="input" type="password" id="recPass" name="password" maxlength="128" autocomplete="new-password" required aria-describedby="recPassHint">' + eyeButton('recEye') + '</span><small id="recPassHint">Не короче 6 символов</small></div>' +
        '<div class="field"><label for="recPass2">Повторите пароль</label><input class="input" type="password" id="recPass2" name="password2" maxlength="128" autocomplete="new-password" required></div>' +
        '</div>' +
        '<p class="muted form-note">Входы в админку на других устройствах сбросятся, а старый код восстановления перестанет работать — сайт выдаст новый.</p>' +
        '<p class="form-error" id="recError" role="alert"></p>' +
        '</form>',
      foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn btn--primary" type="submit" form="recForm" id="recSubmit">Сменить пароль и войти</button>',
      onClose: function () { if (next) next(); }
    });
    var el = m.el, form = el.querySelector('#recForm');
    var loginEl = el.querySelector('#recLogin'), codeEl = el.querySelector('#recCode');
    var passEl = el.querySelector('#recPass'), pass2El = el.querySelector('#recPass2');
    var general = el.querySelector('#recError');
    bindEye(el.querySelector('#recEye'), passEl);
    // «Неверный логин или код» относится к обоим полям: правка любого снимает красную рамку с обоих
    liveClear(form, [loginEl, codeEl]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      Ui.clearErrors(form);
      general.textContent = '';
      var login = loginEl.value.trim();
      // Кириллицу-двойник (Н, К, М, Р, А…) читаем как латиницу — как и сервер. Остальные чужие знаки молча не выбрасываем
      var code = Api.normRecovery(codeEl.value);
      var bad = [];
      if (login.length < 3) bad.push([loginEl, 'Введите логин — не короче 3 символов']);
      if (Api.recoveryHasJunk(codeEl.value)) bad.push([codeEl, 'Код вводится латинскими буквами и цифрами']);
      else if (code.length !== 12) bad.push([codeEl, 'Код — 12 букв и цифр, например ABCD-EFGH-JKMN']);
      bad = bad.concat(passwordProblems(passEl, pass2El));
      if (firstBad(bad)) return;
      var submit = el.querySelector('#recSubmit');
      Ui.busy(submit, Api.recover({ login: login, recoveryCode: code, newPassword: passEl.value }), 'Меняем пароль…').then(function (data) {
        // Пароль уже сменён, старый код сгорел: новый показываем, даже если окно успели закрыть во время запроса
        next = once(function () {
          recoveryCodeModal(data.recoveryCode, {
            title: 'Пароль изменён',
            sub: 'Старый код восстановления больше не работает. Сохраните новый — показываем один раз.',
            biz: data.biz, login: login.toLowerCase(),
            ok: 'Перейти в кабинет',
            onDone: function () { remember('admin'); $('#adminLogin').value = login; App.enter(data); }
          });
        });
        passEl.value = '';
        pass2El.value = '';
        thenShow(m, next);
      }).catch(function (err) {
        if (err.code === 'password') {
          // Не подсказываем, что именно неверно — логин или код: оба поля помечены и ссылаются на общую строку ошибки
          [loginEl, codeEl].forEach(function (x) {
            x.setAttribute('aria-invalid', 'true');
            var ids = (x.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (id) { return id && id !== 'recError'; });
            x.setAttribute('aria-describedby', ids.concat('recError').join(' '));
          });
          Ui.shake(codeEl);
        }
        showServerError(err, general, function (x) {
          return x.code === 'bad' && /парол/i.test(String(x.message || '')) ? passEl : null;
        }, err.code === 'password' ? codeEl : submit);
      });
    });
    return m;
  }

  /* ---------- Мастер подключения Google-таблицы ---------- */
  function openConnect() {
    var connected = Api.mode() === 'google';
    var body = connected
      ? '<div class="alert">' + icon('sheet') + '<div><b>Это устройство уже работает с Google-таблицей.</b><br>Чтобы подключить другую, сначала отключите текущую.</div></div>' +
        '<label class="field"><span>Адрес веб-приложения</span><input class="input" readonly value="' + esc(Api.apiUrl()) + '"></label>'
      : '<div class="alert alert--info">' + icon('cloud') + '<div><b>Это по желанию.</b> Без таблицы всё уже работает: нажмите «Создать кабинет» — данные будут в облаке «Смены», настраивать ничего не нужно. <button class="linklike" type="button" data-to-register>Создать кабинет</button></div></div>' +
        '<ol class="steps-list">' +
        '<li><div><b>Создайте пустую Google-таблицу</b><p>Назовите её, например, «Смена — ' + esc('ваша компания') + '».</p><div class="row"><a class="btn btn--sm" href="https://sheets.new" target="_blank" rel="noopener">' + icon('sheet') + 'Открыть sheets.new</a></div></div></li>' +
        '<li><div><b>Вставьте код Apps Script</b><p>В таблице: <kbd>Расширения</kbd> → <kbd>Apps Script</kbd>. Удалите всё в редакторе и вставьте код целиком, нажмите <kbd>Сохранить</kbd>.</p><div class="row"><button class="btn btn--sm btn--primary" type="button" data-copy-code>' + icon('copy') + 'Скопировать код</button><a class="btn btn--sm" href="apps-script/Code.gs" download="Code.gs">' + icon('download') + 'Скачать Code.gs</a></div></div></li>' +
        '<li><div><b>Запустите setup — получите логин и пароль</b><p>Вверху выберите функцию <kbd>setup</kbd> и нажмите <kbd>Выполнить</kbd>. Google спросит разрешение: <kbd>Проверить разрешения</kbd> → ваш аккаунт → <kbd>Дополнительные настройки</kbd> → <kbd>Перейти к проекту</kbd> → <kbd>Разрешить</kbd>. В журнале внизу появятся логин и пароль администратора. После входа поменяйте их на свои в «Настройках».</p></div></li>' +
        '<li><div><b>Разверните веб-приложение</b><p><kbd>Начать развертывание</kbd> → <kbd>Новое развертывание</kbd> → тип <kbd>Веб-приложение</kbd>. Запуск от имени: <kbd>Я</kbd>, доступ: <kbd>Все</kbd>. Нажмите <kbd>Начать развертывание</kbd> и скопируйте ссылку веб-приложения.</p></div></li>' +
        '<li><div><b>Вставьте ссылку сюда</b><form class="row" id="connectForm" style="margin-top:8px"><input class="input" id="connectUrl" placeholder="https://script.google.com/macros/s/…/exec" inputmode="url" autocomplete="off" aria-label="Ссылка веб-приложения" style="flex:1;min-width:220px"><button class="btn btn--accent" type="submit" id="connectBtn">Подключить</button></form><p class="login__error" id="connectError" role="alert" style="text-align:left"></p></div></li>' +
        '</ol>' +
        '<p class="muted" style="font-size:13px">Таблица подключается к этому устройству. Сотрудникам раздайте ссылку из «Настроек» — их телефоны сами запомнят вашу таблицу. Кабинет в облаке «Смены», если он у вас есть, останется отдельно: данные между ними не переносятся.</p>';
    var m = Ui.modal({
      title: connected ? 'Google-таблица подключена' : 'Своя Google-таблица',
      sub: connected ? '' : 'Пять шагов, один раз. Данные будут храниться в вашем Google-аккаунте.',
      wide: true,
      body: body,
      foot: connected ? '<button class="btn btn--danger" type="button" data-disconnect>Отключить на этом устройстве</button><span class="spacer"></span><button class="btn btn--primary" type="button" data-close>Готово</button>' : ''
    });
    var toReg = m.el.querySelector('[data-to-register]');
    if (toReg) toReg.addEventListener('click', function () {
      // Мастер открыт из админки демо: выходим из демо и открываем «Создать кабинет» на стартовой странице,
      // а не регистрируемся поверх открытой админки
      if (!$('#start') || $('#start').hidden) {
        Api.logout();
        try { history.replaceState(null, '', location.pathname + location.search + '#create'); } catch (e) { /* file:// */ }
        location.reload();
        return;
      }
      m.close();
      setTimeout(openRegister, Ui.reduced() ? 0 : 240);
    });
    var copyBtn = m.el.querySelector('[data-copy-code]');
    if (copyBtn) {
      // Код загружаем сразу при открытии мастера: Safari пускает в буфер обмена только прямо в обработчике нажатия,
      // а после ожидания fetch жест уже истёк
      var copyFail = 'Не получилось скопировать отсюда — нажмите «Скачать Code.gs» и вставьте текст из файла';
      var codeText = null;
      var codeP = fetch('apps-script/Code.gs').then(function (r) {
        if (!r.ok) throw new Error();
        return r.text();
      }).then(function (code) { codeText = code; return code; });
      codeP.catch(function () { /* покажем при нажатии */ });
      copyBtn.addEventListener('click', function () {
        if (codeText !== null) { Ui.copy(codeText, copyFail); return; }
        // Код ещё грузится: Chrome и Firefox скопируют и после ожидания, Safari откажет — тогда честно покажем ошибку
        Ui.busy(copyBtn, codeP.then(function (code) { return Ui.copy(code, copyFail); }, function () {
          Ui.toast(copyFail, 'error');
        }), 'Копируем…');
      });
    }
    var form = m.el.querySelector('#connectForm');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var err = m.el.querySelector('#connectError');
      err.textContent = '';
      Ui.busy(m.el.querySelector('#connectBtn'), Api.connect(m.el.querySelector('#connectUrl').value), 'Подключаем…').then(function (info) {
        m.close();
        Ui.toast('Подключено: ' + info.businessName + '. Войдите логином и паролем из журнала Apps Script.');
        remember('admin');
        setTimeout(function () { location.reload(); }, 900);
      }).catch(function (x) { err.textContent = x.message; });
    });
    var dis = m.el.querySelector('[data-disconnect]');
    if (dis) dis.addEventListener('click', function () {
      Ui.confirm({ title: 'Отключить таблицу на этом устройстве?', text: 'Данные в Google-таблице останутся. Устройство вернётся к облаку «Смены».', ok: 'Отключить', danger: true }).then(function (yes) {
        if (!yes) return;
        Api.disconnect();
        location.reload();
      });
    });
  }

  /* ---------- Вопросы: ответ мягко проявляется при раскрытии ---------- */
  function setupFaq() {
    $$('.faq__item').forEach(function (d) {
      d.addEventListener('toggle', function () {
        if (d.open) Ui.animIn($$('.faq__a > *', d), { y: -8, duration: .5, stagger: .06 });
      });
    });
  }

  /* ---------- Сцена: сетка графика в фоне героя ---------- */
  function buildHeroGrid() {
    var grid = $('#heroGrid');
    if (!grid) return;
    var colors = SmenaCore.COLORS.concat(['#d4ff3a', '#d4ff3a']);
    var cols = window.innerWidth < 640 ? 7 : window.innerWidth < 1100 ? 12 : 18;
    var rows = Math.ceil((grid.parentNode.offsetHeight || 800) / 60) + 1;
    grid.style.setProperty('--cols', cols);
    var html = '';
    for (var i = 0; i < cols * rows; i++) html += '<i></i>';
    grid.innerHTML = html;
    var cells = $$('i', grid);
    var paint = function (cell) { cell.style.setProperty('--c', colors[Math.floor(Math.random() * colors.length)]); cell.classList.add('on'); };
    var initial = cells.filter(function () { return Math.random() < 0.16; });
    initial.forEach(paint);
    if (!window.gsap || Ui.reduced()) return;
    gsap.from(initial, { scale: .3, autoAlpha: 0, duration: .9, ease: 'expo.out', stagger: { each: .012, from: 'start', grid: 'auto' }, delay: .4 });
    var visible = true;
    var io = new IntersectionObserver(function (entries) { visible = entries[0].isIntersecting; });
    io.observe(grid.parentNode);
    observers.push(io);
    timers.push(setInterval(function () {
      if (!visible || document.hidden || document.documentElement.classList.contains('motion-paused')) return;
      for (var k = 0; k < 3; k++) {
        var cell = cells[Math.floor(Math.random() * cells.length)];
        if (cell.classList.contains('on')) {
          gsap.to(cell, { scale: .5, autoAlpha: 0, duration: .5, ease: 'power2.in', onComplete: function (c) { c.classList.remove('on'); gsap.set(c, { clearProps: 'all' }); }, onCompleteParams: [cell] });
        } else {
          paint(cell);
          gsap.fromTo(cell, { scale: .4, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: .7, ease: 'back.out(2)' });
        }
      }
    }, 900));
  }

  /* ---------- Сцена: шаг 1 — неделя закрашивается при прокрутке ---------- */
  function buildMockGrid() {
    var el = $('#mockGrid');
    if (!el) return;
    var people = [['Айгерим', '#5B8DEF', [1, 1, 1, 1, 1, 0, 0], '08–17'], ['Нурлан', '#F2994A', [0, 0, 1, 1, 1, 1, 1], '12–21'], ['Бакыт', '#27AE60', [1, 1, 0, 0, 1, 1, 0], '09–21'], ['Жибек', '#D96BA0', [1, 1, 0, 1, 1, 1, 0], '10–19'], ['Тимур', '#3AAFA9', [0, 1, 1, 1, 1, 1, 0], '11–20']];
    var html = '<span></span>' + ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(function (d) { return '<span>' + d + '</span>'; }).join('');
    people.forEach(function (p) {
      html += '<b>' + p[0] + '</b>' + p[2].map(function (on) { return '<i class="' + (on ? 'on' : '') + '" style="--c:' + p[1] + '">' + (on ? p[3] : '') + '</i>'; }).join('');
    });
    el.innerHTML = html;
    if (!window.gsap || !window.ScrollTrigger || Ui.reduced()) return;
    var on = $$('i.on', el);
    gsap.fromTo(on, { scale: .3, autoAlpha: 0 }, {
      scale: 1, autoAlpha: 1, ease: 'back.out(2)', stagger: .06,
      scrollTrigger: { trigger: el, start: 'top 85%', end: 'top 25%', scrub: .6 }
    });
  }

  /* ---------- Сцена: шаг 2 — телефон «начинает смену» ---------- */
  function phoneScene() {
    var btn = $('#phoneBtn'), time = $('#phoneTime');
    if (!btn || !window.gsap || !window.ScrollTrigger || Ui.reduced()) return;
    var o = { m: 0 };
    var tl = gsap.timeline({ paused: true });
    tl.to(o, { m: 8, duration: 1.2, ease: 'power1.inOut', onUpdate: function () { time.textContent = '08:5' + Math.min(9, 2 + Math.round(o.m)); } })
      .add(function () { time.textContent = '09:00'; })
      .to(btn, { scale: .9, duration: .15, ease: 'power2.in' })
      .add(function () { btn.style.background = '#15171c'; btn.style.color = '#fff'; btn.style.boxShadow = '0 0 0 10px rgba(18,138,71,.22), 0 0 0 22px rgba(18,138,71,.1)'; btn.innerHTML = '<span style="display:grid;gap:4px;justify-items:center"><span style="font-size:26px;font-variant-numeric:tabular-nums">00:00:01</span><span style="font-size:12px;opacity:.75">Смена идёт</span></span>'; })
      .to(btn, { scale: 1, duration: .6, ease: 'back.out(3)' });
    ScrollTrigger.create({ trigger: btn, start: 'top 75%', once: true, onEnter: function () { tl.play(); } });
  }

  function destroy() {
    bizSeq++;
    window.removeEventListener('hashchange', onHashChange);
    clearTimeout(bizAuto);
    // Стартовая страница остаётся в DOM скрытой: пароль из формы входа в ней держать незачем
    var pass = $('#adminPass');
    if (pass) pass.value = '';
    timers.forEach(clearInterval);
    timers = [];
    observers.forEach(function (o) { o.disconnect(); });
    observers = [];
    if (window.ScrollTrigger) ScrollTrigger.getAll().forEach(function (t) { t.kill(); });
    if (window.MotionKit && MotionKit.lenis) { try { MotionKit.lenis.destroy(); } catch (e) { /* уже нет */ } MotionKit.lenis = null; }
    document.documentElement.classList.remove('lenis', 'lenis-smooth');
  }

  return {
    init: init, destroy: destroy, openConnect: openConnect, selectTab: selectTab,
    openRegister: openRegister, recoveryCodeModal: recoveryCodeModal
  };
})();
