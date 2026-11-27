/* «Смена» — общие помощники интерфейса: иконки, форматы, окна, тосты, анимации. */
var Ui = (function () {
  'use strict';
  var U = SmenaCore.util;

  var ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
    calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    wallet: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H19v2.5"/><rect x="3" y="7.5" width="18" height="13" rx="2.5"/><path d="M16 14h2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c1.9.7 3.2 2.5 3.5 5.2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
    brush: '<path d="M18.4 2.6a2 2 0 0 1 2.9 2.9L11 15.8 8.2 13z"/><path d="M7 14.5c-1.9 0-3.5 1.6-3.5 3.5 0 1.2-.5 2-1.5 2.5 1 .7 2.3 1 3.5 1 2.5 0 4.5-2 4.5-4.5z"/>',
    eraser: '<path d="m7 21-4.3-4.3a1.5 1.5 0 0 1 0-2.1L13.4 3.9a1.5 1.5 0 0 1 2.1 0l4.6 4.6a1.5 1.5 0 0 1 0 2.1L10.6 21z"/><path d="M22 21H7M5.5 11.5l7 7"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    print: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM20 14v.01M17 20h4v-3M14 20v.01"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14"/>',
    edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    alert: '<path d="M12 3 2 20.5h20z"/><path d="M12 10v4.5M12 17.5v.01"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18M3 15h18M9 4v16"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.7-4.4L3 9M3 4v5h5M4 13a8 8 0 0 0 14.7 4.4L21 15M21 20v-5h-5"/>',
    sheet: '<rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    lock: '<rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>',
    cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.5 9.2 4.7 4.7 0 0 0 7 18.5z"/>',
    building: '<rect x="4" y="3" width="12" height="18" rx="2"/><path d="M16 9h2.5A1.5 1.5 0 0 1 20 10.5V21M8 7.5h4M8 11.5h4M8 15.5h4M9.5 21v-2.5h1V21"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.3 7.5 9.5 4.3-1.2 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>'
  };
  function icon(name, cls) {
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }
  var LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2.2" fill="#d4ff3a"/><rect x="13" y="3" width="8" height="8" rx="2.2" fill="#fff" opacity=".3"/><rect x="3" y="13" width="8" height="8" rx="2.2" fill="#fff" opacity=".3"/><rect x="13" y="13" width="8" height="8" rx="2.2" fill="#fff"/></svg>';

  /* ---------- Текст и форматы ---------- */
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var nf = new Intl.NumberFormat('ru-RU');
  function money(n, cur) { return nf.format(Math.round(n || 0)) + (cur ? ' ' + cur : ''); }
  function numRu(n, digits) {
    var v = Math.round((n || 0) * Math.pow(10, digits || 0)) / Math.pow(10, digits || 0);
    return String(v).replace('.', ',');
  }
  function hours(h) { return numRu(h, 2) + ' ч'; }
  function hm(minutes) {
    minutes = Math.max(0, Math.round(minutes));
    var h = Math.floor(minutes / 60), m = minutes % 60;
    return (h ? h + ' ч ' : '') + (m || !h ? m + ' мин' : '').trim();
  }
  function clock(ms) {
    ms = Math.max(0, ms);
    var s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return U.pad(h) + ':' + U.pad(m) + ':' + U.pad(sec);
  }
  function plural(n, one, few, many) {
    n = Math.abs(n) % 100; var n1 = n % 10;
    if (n > 10 && n < 20) return many;
    if (n1 > 1 && n1 < 5) return few;
    if (n1 === 1) return one;
    return many;
  }
  function utcDate(date) { var p = date.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12)); }
  var fmtDow = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', timeZone: 'UTC' });
  var fmtDayMon = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  var fmtDayMonLong = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  var fmtFull = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  var fmtMonth = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  function dow(date) { return fmtDow.format(utcDate(date)).replace('.', ''); }
  function dayMon(date) { return fmtDayMon.format(utcDate(date)).replace('.', ''); }
  function dayMonLong(date) { return fmtDayMonLong.format(utcDate(date)); }
  function fullDate(date) { return fmtFull.format(utcDate(date)); }
  function monthLabel(month) { return fmtMonth.format(utcDate(month + '-01')).replace(/\s?г\.?$/, ''); }
  function shortDate(date) { return date.slice(8, 10) + '.' + date.slice(5, 7); }
  function rangeLabel(from, to) {
    if (from.slice(0, 7) === to.slice(0, 7)) return +from.slice(8, 10) + '–' + dayMonLong(to);
    return dayMon(from) + ' – ' + dayMon(to);
  }
  function relDay(date, today) {
    var d = U.diffDays(today, date);
    if (d === 0) return 'Сегодня';
    if (d === 1) return 'Завтра';
    if (d === -1) return 'Вчера';
    return dow(date) + ', ' + dayMon(date);
  }
  function timeOf(iso, tz) { return iso ? U.localTime(U.parseMs(iso), tz) : '—'; }
  function initials(name) {
    var p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  }
  function payLabel(staff, cur) {
    var r = money(staff.rate, cur);
    return staff.payType === 'hour' ? r + ' / час' : staff.payType === 'shift' ? r + ' / смена' : r + ' / месяц';
  }
  var PAY_NAMES = { hour: 'В час', shift: 'За смену', month: 'Оклад' };
  var ADJ_NAMES = { bonus: 'Премия', fine: 'Штраф', advance: 'Аванс', payout: 'Выплата' };
  // Названия цветов SmenaCore.COLORS для экранного диктора: «Цвет: синий», а не «Цвет #5B8DEF»
  var COLOR_NAMES = {
    '#5B8DEF': 'синий', '#F2994A': 'оранжевый', '#27AE60': 'зелёный', '#EB5757': 'красный', '#9B51E0': 'фиолетовый', '#2D9CDB': 'голубой',
    '#E2B93B': 'жёлтый', '#E07A5F': 'терракотовый', '#3AAFA9': 'бирюзовый', '#BB6BD9': 'сиреневый', '#6C7A89': 'серый', '#D96BA0': 'розовый'
  };
  function colorName(hex) { return COLOR_NAMES[String(hex || '').toUpperCase()] || 'свой цвет'; }
  function avatar(staff, size) {
    return '<span class="avatar' + (size ? ' avatar--' + size : '') + '" style="--c:' + esc(staff.color || '#5B8DEF') + '" aria-hidden="true">' + esc(initials(staff.name)) + '</span>';
  }

  /* ---------- DOM ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function html(el, markup) { el.innerHTML = markup; return el; }

  /* ---------- Тосты ---------- */
  function toast(message, type) {
    var root = $('#toasts');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'toast toast--' + (type || 'ok');
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.textContent = message;
    root.appendChild(el);
    if (window.gsap && !reduced()) gsap.from(el, { y: 20, autoAlpha: 0, duration: .45, ease: 'power3.out' });
    setTimeout(function () {
      if (window.gsap && !reduced()) gsap.to(el, { y: 10, autoAlpha: 0, duration: .3, onComplete: function () { el.remove(); } });
      else el.remove();
    }, type === 'error' ? 5200 : 3200);
  }
  function error(e) { toast((e && e.message) || String(e), 'error'); }

  /* ---------- Окна ---------- */
  var openModals = [];
  function modal(opts) {
    var root = document.createElement('div');
    root.className = 'modal';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    var titleId = 'm' + Math.random().toString(36).slice(2);
    root.setAttribute('aria-labelledby', titleId);
    root.innerHTML =
      '<div class="modal__backdrop" data-close></div>' +
      '<div class="modal__box' + (opts.wide ? ' modal__box--wide' : '') + '">' +
      '<div class="modal__head"><div><h2 id="' + titleId + '">' + esc(opts.title || '') + '</h2>' + (opts.sub ? '<p>' + opts.sub + '</p>' : '') + '</div>' +
      '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-close aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal__body">' + (opts.body || '') + '</div>' +
      (opts.foot ? '<div class="modal__foot">' + opts.foot + '</div>' : '') +
      '</div>';
    var prevFocus = document.activeElement;
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';
    var api = {
      el: root,
      close: function () {
        if (!root.parentNode) return;
        var done = function () {
          root.remove();
          openModals = openModals.filter(function (m) { return m !== api; });
          if (!openModals.length) document.body.style.overflow = '';
          if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch (e) { /* элемент мог исчезнуть */ }
          if (opts.onClose) opts.onClose();
        };
        if (window.gsap && !reduced()) {
          gsap.to(root.querySelector('.modal__box'), { y: 24, autoAlpha: 0, duration: .22, ease: 'power2.in' });
          gsap.to(root.querySelector('.modal__backdrop'), { autoAlpha: 0, duration: .22, onComplete: done });
        } else done();
      }
    };
    openModals.push(api);
    root.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) api.close(); });
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); api.close(); }
      if (e.key === 'Tab') {
        var f = $$('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])', root).filter(function (x) { return x.offsetParent !== null; });
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    // Фокус — только на кнопку (div-подложка с data-close фокус не принимает). В опасных подтверждениях
    // нет .btn--primary, и фокус встаёт на «Отмена», а не на «Удалить»: случайный Enter ничего не удалит.
    var first = root.querySelector('[autofocus]') || root.querySelector('.modal__body input, .modal__body select, .modal__body textarea') ||
      root.querySelector('.modal__foot .btn--primary') || root.querySelector('.modal__foot button[data-close]') || root.querySelector('button[data-close]');
    var focusFirst = function () {
      // Только если это окно верхнее: повтор в конце анимации не должен уводить фокус из открытого поверх подтверждения
      if (!first || !root.parentNode || openModals[openModals.length - 1] !== api || root.contains(document.activeElement)) return;
      try { first.focus(); } catch (e) { /* нет фокуса */ }
    };
    if (window.gsap && !reduced()) {
      gsap.from(root.querySelector('.modal__backdrop'), { autoAlpha: 0, duration: .25 });
      // Пока окно скрыто анимацией (visibility: hidden), фокус не встаёт — повторяем в конце появления
      gsap.from(root.querySelector('.modal__box'), { y: 34, autoAlpha: 0, scale: .98, duration: .45, ease: 'expo.out', clearProps: 'transform', onComplete: focusFirst });
    }
    setTimeout(focusFirst, 30);
    if (opts.onOpen) opts.onOpen(root, api);
    return api;
  }
  function confirmBox(opts) {
    return new Promise(function (resolve) {
      var answered = false;
      var m = modal({
        title: opts.title, sub: opts.text ? esc(opts.text) : '',
        body: opts.body || '',
        foot: '<button class="btn btn--ghost" type="button" data-close>Отмена</button><button class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" type="button" data-ok>' + esc(opts.ok || 'Да') + '</button>',
        onClose: function () { if (!answered) resolve(false); }
      });
      m.el.querySelector('[data-ok]').addEventListener('click', function () {
        answered = true;
        var extra = opts.collect ? opts.collect(m.el) : true;
        m.close();
        resolve(extra);
      });
    });
  }
  // Кнопка «занята» на время запроса. label — что слышит экранный диктор («Входим…», «Удаляем…»)
  function busy(btn, promise, label) {
    if (!btn) return promise;
    var old = btn.innerHTML, w = btn.offsetWidth;
    btn.disabled = true;
    btn.style.minWidth = w + 'px';
    btn.innerHTML = '<span class="spinner" aria-hidden="true"></span><span class="sr-only">' + esc(label || 'Подождите…') + '</span>';
    return promise.finally(function () { btn.disabled = false; btn.innerHTML = old; btn.style.minWidth = ''; });
  }
  // «Скопировано» — только если буфер правда изменился; иначе тост с ошибкой (failMessage — свой текст).
  // Промис не отклоняется и отдаёт true/false.
  function copy(text, failMessage) {
    var finish = function (ok) {
      if (ok) toast('Скопировано');
      else toast(failMessage || 'Не получилось скопировать — выделите текст и скопируйте вручную', 'error');
      return ok;
    };
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return finish(true); }, function () { return finish(fallbackCopy(text)); });
    }
    return Promise.resolve(finish(fallbackCopy(text)));
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ta.setSelectionRange(0, text.length); } catch (e) { /* старые браузеры */ }
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return !!ok;
  }
  // Ошибка у поля формы: текст под полем, aria-invalid и связь через aria-describedby.
  // Пустой message убирает ошибку. Текст кладём в .field__error внутри той же .field (создаём, если нет).
  var errSeq = 0;
  function fieldError(input, message) {
    if (!input) return;
    var field = input.closest('.field') || input.parentNode;
    // Поле-обёртка <label>: текст внутри неё стал бы частью названия поля — кладём ошибку сразу после
    var asLabel = field.tagName === 'LABEL';
    var box = asLabel ? (field.nextElementSibling && field.nextElementSibling.classList.contains('field__error') ? field.nextElementSibling : null) : field.querySelector('.field__error');
    if (!box) {
      box = document.createElement('small');
      box.className = 'field__error' + (asLabel ? ' field__error--after' : '');
      box.id = 'fe' + (++errSeq) + Math.random().toString(36).slice(2, 6);
      box.setAttribute('aria-live', 'polite');
      if (asLabel) field.parentNode.insertBefore(box, field.nextSibling); else field.appendChild(box);
    }
    box.textContent = message || '';
    var ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (x) { return x && x !== box.id; });
    if (message) {
      ids.push(box.id);
      input.setAttribute('aria-invalid', 'true');
    } else input.removeAttribute('aria-invalid');
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' ')); else input.removeAttribute('aria-describedby');
  }
  // Снять все ошибки полей внутри формы (или любого контейнера)
  function clearErrors(root) {
    if (!root) return;
    $$('[aria-invalid="true"]', root).forEach(function (input) { fieldError(input, ''); });
    $$('.field__error', root).forEach(function (b) { b.textContent = ''; });
  }
  // Вернуть фокус, если он «выпал» на body: кнопка на время запроса выключается (busy), и браузер снимает с неё фокус.
  // Без этого после ошибки сервера Tab и Escape уходят мимо открытого окна.
  function refocus(el) {
    var a = document.activeElement;
    if (!el || !el.isConnected || (a && a !== document.body && a.isConnected)) return;
    try { el.focus(); } catch (e) { /* нет фокуса */ }
  }

  function download(filename, text, type) {
    var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function qrSvg(text) {
    if (typeof qrcode !== 'function') return '<p class="muted">QR-код не загрузился — отправьте ссылку текстом.</p>';
    var q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  }

  /* ---------- Тема ---------- */
  function theme() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t) return t;
    return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function toggleTheme() {
    var next = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('smena.theme', next); } catch (e) { /* без памяти */ }
    $$('[data-theme-icon]').forEach(function (el) { el.innerHTML = icon(next === 'dark' ? 'sun' : 'moon'); });
  }
  function themeButton() {
    return '<button class="btn btn--ghost btn--icon btn--sm" type="button" data-action="theme" aria-label="Сменить тему" data-theme-icon>' + icon(theme() === 'dark' ? 'sun' : 'moon') + '</button>';
  }

  /* ---------- Анимации (уважают «уменьшить движение») ---------- */
  function reduced() { return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function animIn(targets, opts) {
    if (!window.gsap || reduced()) return;
    var list = typeof targets === 'string' ? $$(targets) : targets;
    if (!list || (list.length !== undefined && !list.length)) return;
    gsap.from(list, Object.assign({ y: 16, autoAlpha: 0, duration: .6, ease: 'expo.out', stagger: .04, clearProps: 'transform,opacity,visibility' }, opts || {}));
  }
  function counter(el, value, format) {
    if (!el) return;
    format = format || function (v) { return nf.format(Math.round(v)); };
    if (!window.gsap || reduced()) { el.textContent = format(value); return; }
    var o = { v: 0 };
    gsap.to(o, { v: value, duration: 1.1, ease: 'power3.out', onUpdate: function () { el.textContent = format(o.v); } });
  }
  function pop(el) {
    if (!el || !window.gsap || reduced()) return;
    gsap.fromTo(el, { scale: .82 }, { scale: 1, duration: .5, ease: 'back.out(2.6)', clearProps: 'transform' });
  }
  function shake(el) {
    if (!el || !window.gsap || reduced()) return;
    gsap.fromTo(el, { x: 0 }, { x: 0, duration: .45, ease: 'none', keyframes: { x: [0, -10, 9, -7, 5, -2, 0] }, clearProps: 'transform' });
  }

  return {
    icon: icon, LOGO: LOGO, esc: esc, money: money, numRu: numRu, hours: hours, hm: hm, clock: clock, plural: plural,
    dow: dow, dayMon: dayMon, dayMonLong: dayMonLong, fullDate: fullDate, monthLabel: monthLabel, shortDate: shortDate,
    rangeLabel: rangeLabel, relDay: relDay, timeOf: timeOf, initials: initials, payLabel: payLabel, avatar: avatar,
    PAY_NAMES: PAY_NAMES, ADJ_NAMES: ADJ_NAMES, colorName: colorName,
    $: $, $$: $$, html: html, toast: toast, error: error, modal: modal, confirm: confirmBox, busy: busy, copy: copy,
    fieldError: fieldError, clearErrors: clearErrors, refocus: refocus,
    download: download, qrSvg: qrSvg, theme: theme, toggleTheme: toggleTheme, themeButton: themeButton,
    reduced: reduced, animIn: animIn, counter: counter, pop: pop, shake: shake
  };
})();
