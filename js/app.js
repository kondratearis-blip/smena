/* «Смена» — запуск: стартовая страница, кабинет сотрудника или админка. */
var App = (function () {
  'use strict';
  var $ = Ui.$;
  var leaving = false;

  function boot() {
    Api.onAuthLost(function (e) {
      if (leaving) return;
      leaving = true;
      Ui.toast(e.message, 'error');
      setTimeout(logout, 1400);
    });
    var s = Api.session();
    if (s) enter({ role: s.role }, true);
    else showStart();
  }

  function showStart() {
    document.documentElement.classList.remove('has-session');
    $('#start').hidden = false;
    $('#app').hidden = true;
    Start.init();
  }

  // «К содержимому» в приложении ведёт на #appMain (id="main" остаётся у стартовой страницы).
  // Переход делаем сами, без смены адреса: иначе из него пропадёт #b= или #c= сотрудника или раздел админки.
  function pointSkipLink() {
    var link = $('a.skip-link');
    if (!link || link.getAttribute('data-app') === '1') return;
    link.setAttribute('href', '#appMain');
    link.setAttribute('data-app', '1');
    link.addEventListener('click', function (e) {
      // Адрес не трогаем никогда: пока кабинет или админка грузятся, #appMain ещё нет — тогда просто ничего не делаем
      e.preventDefault();
      e.stopPropagation();
      var target = document.getElementById('appMain');
      if (target) target.focus();
    });
  }

  function enter(data, fromBoot) {
    if (!fromBoot) Start.destroy();
    document.documentElement.classList.add('has-session');
    $('#start').hidden = true;
    var app = $('#app');
    app.hidden = false;
    pointSkipLink();
    window.scrollTo(0, 0);
    if (data.role === 'worker') {
      // Компанию (#b=) или таблицу (#c=) держим в адресе страницы: ярлык и закладка с кабинета вернут их и без localStorage
      Api.keepLinkInAddress();
      document.title = 'Мой кабинет · Смена';
      if (data.worker) return Cabinet.mount(app, data.worker);
      app.innerHTML = '<div class="loading" style="min-height:100svh"><span class="spinner"></span>Загружаем ваш график…</div>';
      Api.call('me').then(function (d) { Cabinet.mount(app, d); }).catch(function (e) {
        // Сессия потеряна или кабинет компании удалён: Api уже вызвал onAuthLost, сейчас будет выход
        if (e.code === 'auth' || e.code === 'nobiz') return;
        app.innerHTML = '<div class="empty" style="padding-top:22vh"><b>Не получилось загрузить</b>' + Ui.esc(e.message) +
          '<div class="row" style="justify-content:center;margin-top:16px"><button class="btn btn--primary" type="button" onclick="location.reload()">Повторить</button><button class="btn btn--ghost" type="button" onclick="App.logout()">Выйти</button></div></div>';
      });
      return;
    }
    Admin.mount(app);
  }

  // Выход одинаков для облака, таблицы и демо. После демо устройство возвращается в облако.
  function logout() {
    Api.logout();
    // Раздел админки из адреса убираем, а ссылку на компанию (#b=) или таблицу (#c=) оставляем
    try { history.replaceState(null, '', location.pathname + location.search + Api.linkHash()); } catch (e) { /* file:// */ }
    location.reload();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  return { enter: enter, logout: logout };
})();
