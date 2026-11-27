// Компания в облаке «Смены»: один Durable Object на компанию, внутри — то же ядро js/core.js
// поверх хранилища блоками (chunk-store.js). Логика — обычный класс, обёртка DurableObject — в index.js.
// Методы не бросают ошибок наружу, а возвращают ответ в формате ядра { ok, data } / { ok: false, error, code }.

import SmenaCore from '../../js/core.js';
import { createChunkStore, createTables } from './chunk-store.js';
import { LOGIN_RE, MESSAGES, asText, normLogin, waitText, isQuotaError, quotaFail } from './registry.js';

export const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const NOBIZ = { ok: false, error: MESSAGES.nobiz, code: 'nobiz' };
const PIN_LIMIT = { max: 20, windowMs: 15 * 60000 }; // неверных кодов сотрудников с адреса (в памяти, см. ниже)
// Счётчики паузы входа на компанию, которые снимает «Сбросить блокировку входа» (по адресу — нет, они проходят сами)
const COMPANY_LOCK_KEYS = ['fails_w', 'fails_a', 'fails_ax', 'fails_pw', 'fails_rec'];
const RECOVER_BIZ_LIMIT = { max: 5, windowMs: 3600000 }; // неверных кодов восстановления на компанию
const RECOVER_IP_LIMIT = { max: 10, windowMs: 3600000 }; // и с адреса
// Неверный пароль при входе в кабинете (новый код восстановления, удаление, смена логина/пароля).
// Без паузы украденный токен позволил бы подбирать пароль бесконечно.
const PASSWORD_LIMIT = { max: 10, windowMs: 3600000 };
const BAD_RECOVERY = 'Неверный логин или код восстановления';
const WRONG_OLD_PASSWORD = 'Текущий пароль неверный'; // тот же текст, что у ядра в changeCredentials
const ROLLBACK = new Error('откат смены логина и пароля'); // метка для transactionSync, наружу не уходит

function serverError() { return { ok: false, error: MESSAGES.server, code: 'server' }; }
function fail(error, code) { return { ok: false, error, code }; }
// Исключение → ответ: кончился лимит Cloudflare — 'quota' (повторять сразу бесполезно), иначе общий 'server'
function errorOf(e) { return isQuotaError(e) ? quotaFail() : serverError(); }

function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Кириллица, похожая на латиницу: код восстановления часто набирают в русской раскладке
const RECOVERY_LOOKALIKE = { 'А': 'A', 'В': 'B', 'Е': 'E', 'Ё': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X' };

// Код восстановления при проверке: регистр, пробелы, дефисы и похожая кириллица не важны
export function normRecovery(code) {
  return asText(code).toUpperCase().replace(/[АВЕЁКМНОРСТУХ]/g, (ch) => RECOVERY_LOOKALIKE[ch]).replace(/[^A-Z0-9]/g, '');
}

// Название бизнеса для подтверждения удаления: кавычки любого вида, регистр и лишние пробелы не важны
// (то же правило у сайта в окне удаления)
export function normBusinessName(name) {
  return asText(name).replace(/[«»“”„‟"'‘’]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
}

function defaultRandomBytes(n) { return Array.from(crypto.getRandomValues(new Uint8Array(n))); }

// Проверка полей регистрации (до похода в реестр, чтобы не тратить лимиты на опечатки)
export function validateRegister(req) {
  const businessName = asText(req.businessName).trim().replace(/\s+/g, ' ');
  if (businessName.length < 2 || businessName.length > 60) return fail('Название бизнеса — от 2 до 60 символов', 'bad');
  const login = normLogin(req.login);
  if (!LOGIN_RE.test(login)) return fail(MESSAGES.badLogin, 'bad');
  const password = typeof req.password === 'string' ? req.password : '';
  if (password.length < 6) return fail('Пароль — минимум 6 символов', 'bad');
  if (password.length > 128) return fail('Пароль — не длиннее 128 символов', 'bad');
  let tzOffset = 360;
  if (req.tzOffset !== undefined && req.tzOffset !== null && req.tzOffset !== '') {
    const n = Number(req.tzOffset);
    if (!isFinite(n) || Math.round(n) < -720 || Math.round(n) > 840) return fail('Неверный часовой пояс', 'bad');
    tzOffset = Math.round(n);
  }
  return { ok: true, businessName, login, password, tzOffset };
}

export function validateNewPassword(password) {
  password = typeof password === 'string' ? password : '';
  if (password.length < 6) return fail('Пароль — минимум 6 символов', 'bad');
  if (password.length > 128) return fail('Пароль — не длиннее 128 символов', 'bad');
  return null;
}

// Счётчик неудач в памяти: адрес → отметки времени. Это только первая линия: объект засыпает через ~10 секунд
// простоя и память теряет. Настоящие лимиты по адресу (коды сотрудников, восстановление) — в реестре.
function recentFails(map, key, now, windowMs) {
  const list = (map.get(key) || []).filter((x) => now - x < windowMs);
  if (list.length) map.set(key, list); else map.delete(key);
  return list;
}
function pruneMap(map, now, windowMs) {
  if (map.size < 2000) return;
  map.forEach((list, key) => { if (!list.some((x) => now - x < windowMs)) map.delete(key); });
}

export class BusinessLogic {
  /**
   * ctx — как у Durable Object: ctx.storage.sql, transactionSync, deleteAll.
   * opts.now, opts.randomBytes — для тестов.
   */
  constructor(ctx, env, opts) {
    opts = opts || {};
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.now = opts.now || (() => Date.now());
    this.randomBytes = opts.randomBytes || defaultRandomBytes;
    this.ready = null; // null — ещё не проверяли
    this.store = null;
    this.core = null;
    this.pinFails = new Map();
    this.recoverIpFails = new Map();
    this.probeSeq = 0;
    this.inTx = false; // идёт atomic(): запись блоков хранилища идёт внутри неё, без вложенной транзакции
  }

  // Компания существует, если есть таблица priv и в ней пароль админа. Проверка только читает:
  // опечатка в коде компании не должна создавать хранилище. Пароль проверяем потому, что
  // недоделанная регистрация (сбой посреди записи) не должна выглядеть живой компанией:
  // иначе Worker никогда не освободил бы её логин (dropOrphan, healTakenLogin).
  isReady() {
    if (this.ready === null) {
      const rows = this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'priv'").toArray();
      this.ready = rows.length > 0 &&
        this.sql.exec("SELECT key FROM priv WHERE key = 'adminHash'").toArray().length > 0;
    }
    return this.ready;
  }

  // Несколько записей — одной транзакцией: сорвалась любая (лимит Cloudflare) — не меняется ничего.
  // После отката кеш хранилища мог запомнить записи, которых в базе нет, — забываем его.
  atomic(fn) {
    const storage = this.ctx.storage;
    if (this.inTx || typeof storage.transactionSync !== 'function') return fn();
    this.inTx = true;
    try {
      return storage.transactionSync(fn);
    } catch (e) {
      if (this.store) this.store.reset();
      throw e;
    } finally {
      this.inTx = false;
    }
  }

  getCore() {
    if (!this.core) {
      const storage = this.ctx.storage;
      this.store = createChunkStore(this.sql, {
        // Внутри atomic() блоки пишутся в её транзакцию: вложенных транзакций не делаем
        transaction: (fn) => (!this.inTx && typeof storage.transactionSync === 'function' ? storage.transactionSync(fn) : fn())
      });
      this.core = SmenaCore.createCore(this.store, { now: () => this.now(), randomBytes: this.randomBytes });
    }
    return this.core;
  }

  forget() {
    this.ready = false;
    this.store = null;
    this.core = null;
  }

  // Ошибки ядра вида «Ошибка на сервере: …» наружу не отдаём — только в журнал.
  // Кончился лимит Cloudflare — отдельный ответ 'quota': повторять до 06:00 по Бишкеку бесполезно.
  clean(res) {
    if (res && !res.ok && res.code === 'server') {
      console.error('core:', res.error);
      return isQuotaError(res.error) ? quotaFail() : serverError();
    }
    return res;
  }

  // Проверка «запись работает» перед любой проверкой пароля, кода сотрудника или кода восстановления.
  // Когда лимит записей Cloudflare исчерпан, чтение работает, а запись счётчика неудач падает:
  // без этой проверки неверный пароль давал бы «ошибку», верный — вход, и паузы бы не работали.
  // Поэтому сначала пишем свежее значение; не записалось — вход закрыт, секрет не проверяем.
  // Ответ при любом сбое записи — 'quota' (договор C1): точный текст ошибки Cloudflare при исчерпанном
  // лимите не проверен, а «попробуйте ещё раз» до 06:00 только множило бы бесполезные попытки.
  // Возвращает null, если можно продолжать, иначе готовый ответ.
  authGate() {
    try {
      this.getCore();
      let value = String(this.now()) + ':' + (++this.probeSeq);
      if (this.store.getPrivate('authProbe') === value) value += ':' + this.probeSeq;
      this.store.setPrivate('authProbe', value);
      return null;
    } catch (e) {
      console.error('business.authGate: запись не прошла, вход закрыт:', e && e.message);
      return quotaFail();
    }
  }

  newRecoveryCodeValue() {
    let s = '';
    while (s.length < 12) {
      const bytes = this.randomBytes(16);
      for (let i = 0; i < bytes.length && s.length < 12; i++) {
        if (bytes[i] < 248) s += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
      }
    }
    return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
  }

  // Список отметок неудач из priv (fails_rec, fails_pw) — только свежие
  failList(key, now, windowMs) {
    let list = [];
    try { list = JSON.parse(this.store.getPrivate(key) || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) list = [];
    return list.filter((x) => typeof x === 'number' && now - x < windowMs);
  }

  // Обнулить счётчик, только если в нём что-то есть: лишняя запись — лишние строки в лимите
  clearFails(key) {
    const v = this.store.getPrivate(key);
    if (v !== null && v !== '[]') this.store.setPrivate(key, '[]');
  }

  // Выпустить новый код восстановления: в базе только хеш с солью
  setRecoveryCode() {
    const core = this.getCore();
    const code = this.newRecoveryCodeValue();
    const salt = core.rid(12);
    this.store.setPrivate('recoverySalt', salt);
    this.store.setPrivate('recoveryHash', core.passwordHash(normRecovery(code), salt));
    return code;
  }

  /* ----- RPC ----- */

  // Создать компанию. Вызывает только Worker после того, как реестр выдал код компании.
  async init(params) {
    try {
      if (this.isReady()) {
        console.error('business.init: компания уже создана');
        return serverError();
      }
      const v = validateRegister(params || {});
      if (!v.ok) return v;
      // Всё ниже — без await и одной транзакцией: сбой посреди записи (лимит Cloudflare) не оставит
      // недоделанной компании — ни таблиц, ни половины ключей
      let recoveryCode = '';
      let res = null;
      this.atomic(() => {
        createTables(this.sql);
        this.ready = true;
        const core = this.getCore();
        core.setAdminLogin(v.login);
        core.setAdminPassword(v.password);
        this.store.lock(() => {
          core.setSetting('businessName', v.businessName);
          core.setSetting('tzOffset', String(v.tzOffset));
        });
        recoveryCode = this.setRecoveryCode();
        res = core.handle({ action: 'adminLogin', login: v.login, password: v.password });
        if (!res.ok) throw new Error('adminLogin после создания: ' + res.error);
      });
      const core = this.getCore();
      return {
        ok: true,
        data: { token: res.data.token, role: 'admin', name: res.data.name, adminLogin: core.adminLoginName(), businessName: v.businessName, recoveryCode }
      };
    } catch (e) {
      // Недоделанную компанию стираем целиком
      this.forget();
      try { await this.ctx.storage.deleteAll(); } catch (e2) { console.error('business.init deleteAll:', e2); }
      this.forget();
      if (e && e.isApp) return fail(e.message, e.code);
      console.error('business.init:', e);
      return errorOf(e);
    }
  }

  // Для Worker: есть ли у компании данные (только читает). Нужен, чтобы освободить логин брошенной регистрации.
  exists() {
    try {
      return { ok: true, exists: this.isReady() };
    } catch (e) {
      console.error('business.exists:', e);
      return errorOf(e);
    }
  }

  // Действия ядра + newRecoveryCode и deleteBusiness. ip — адрес клиента (для лимита кодов сотрудников).
  async handle(req, ip) {
    try {
      req = req || {};
      if (!this.isReady()) return NOBIZ;
      ip = String(ip || 'local');
      switch (req.action) {
        case 'login': return this.workerLogin(req, ip);
        case 'adminLogin': {
          // Пароль проверяет ядро (со своей паузой по компании) — но только если запись работает
          const gate = this.authGate();
          if (gate) return gate;
          return this.clean(this.getCore().handle(req));
        }
        case 'newRecoveryCode': return this.newRecoveryCode(req);
        case 'deleteBusiness': return await this.deleteBusiness(req);
        case 'resetLoginLocks': return this.resetLoginLocks(req);
        case 'exportAll': return this.exportAll(req);
        case 'changeCredentials': {
          // Сначала токен и текущий пароль с паузой после серии ошибок, потом — ядро одной транзакцией
          const err = this.checkAdmin(req, 'oldPassword', WRONG_OLD_PASSWORD);
          if (err) return err;
          return this.clean(this.changeCredentialsAtomic(req));
        }
        default: return this.clean(this.getCore().handle(req));
      }
    } catch (e) {
      console.error('business.handle:', e);
      return errorOf(e);
    }
  }

  // Проверка перед сменой логина: Worker занимает новый логин в реестре только после неё.
  // Иначе без входа можно было бы перебирать, какие логины заняты (ответ «Этот логин уже занят»).
  precheckAdmin(req) {
    try {
      req = req || {};
      if (!this.isReady()) return NOBIZ;
      return this.checkAdmin(req, 'oldPassword', WRONG_OLD_PASSWORD) || { ok: true };
    } catch (e) {
      console.error('business.precheckAdmin:', e);
      return errorOf(e);
    }
  }

  // Вход сотрудника по коду: поверх лимита ядра по компании — лимит неверных кодов с адреса
  workerLogin(req, ip) {
    const now = this.now();
    const list = recentFails(this.pinFails, ip, now, PIN_LIMIT.windowMs);
    if (list.length >= PIN_LIMIT.max) {
      return fail(MESSAGES.pinLimit + Math.max(1, Math.ceil((PIN_LIMIT.windowMs - (now - list[0])) / 60000)) + ' мин.', 'limit');
    }
    const gate = this.authGate();
    if (gate) return gate;
    const res = this.getCore().handle(req);
    if (!res.ok && res.code === 'pin') {
      list.push(now);
      this.pinFails.set(ip, list.slice(-PIN_LIMIT.max * 2));
      pruneMap(this.pinFails, now, PIN_LIMIT.windowMs);
    }
    return this.clean(res);
  }

  // Токен админа + пароль (поле field). 10 неверных паролей за час на компанию — пауза (limit).
  // Строка счётчика пишется только при ошибке.
  checkAdmin(req, field, wrongText) {
    const core = this.getCore();
    if (!core.verifyAdminToken(req.token)) return fail('Войдите как администратор', 'auth');
    const now = this.now();
    const list = this.failList('fails_pw', now, PASSWORD_LIMIT.windowMs);
    if (list.length >= PASSWORD_LIMIT.max) return fail(waitText(PASSWORD_LIMIT.windowMs - (now - list[0])), 'limit');
    const gate = this.authGate();
    if (gate) return gate;
    // Неверный пароль — не 'auth': иначе сайт решит, что сессия потеряна, и выкинет из кабинета
    if (!core.checkAdminPassword(asText(req[field]))) {
      list.push(now);
      this.store.setPrivate('fails_pw', JSON.stringify(list.slice(-PASSWORD_LIMIT.max * 2)));
      return fail(wrongText, 'password');
    }
    this.clearFails('fails_pw');
    return null;
  }

  // Смена логина и пароля — одной транзакцией: если запись сорвалась посередине (лимит Cloudflare),
  // не остаётся половины — логин сменён, пароль нет, а старый токен уже не действует.
  // Любой отказ ядра — откат: неудачная смена ничего не меняет.
  // Сброс блоков хранилища (store.lock) внутри atomic() идёт в ту же транзакцию, без вложенной.
  changeCredentialsAtomic(req) {
    const core = this.getCore();
    let res = null;
    try {
      // atomic() после отката сам забывает кеш хранилища: следующее чтение — из базы
      this.atomic(() => {
        res = core.handle(req);
        if (!res || !res.ok) throw ROLLBACK;
      });
      return res;
    } catch (e) {
      if (e === ROLLBACK) return res;
      throw e;
    }
  }

  // Новый код восстановления: соль и хеш — одной транзакцией. Иначе сбой между ними (лимит Cloudflare)
  // молча убил бы старый код, а новый человек так и не увидел бы.
  newRecoveryCode(req) {
    const err = this.checkAdmin(req, 'password', 'Неверный пароль');
    if (err) return err;
    let recoveryCode = '';
    this.atomic(() => { recoveryCode = this.setRecoveryCode(); });
    return { ok: true, data: { recoveryCode } };
  }

  // Снять паузу входа после неверных попыток (облако): токен админа + текущий пароль (password).
  // Без пароля украденный токен снимал бы паузу ядра и подбирал пароль через adminLogin без конца.
  // Снимаются счётчики компании; лимиты «с этой сети» в реестре проходят сами.
  resetLoginLocks(req) {
    const err = this.checkAdmin(req, 'password', 'Неверный пароль');
    if (err) return err;
    COMPANY_LOCK_KEYS.forEach((k) => this.clearFails(k));
    return { ok: true, data: { ok: true } };
  }

  // Все данные одной строкой JSON: Worker отдаёт её как есть, не разбирая и не собирая заново
  // (у Worker на бесплатном тарифе 10 мс процессора, а выгрузка за год — мегабайты)
  exportAll(req) {
    const res = this.clean(this.getCore().handle(req));
    if (!res.ok) return res;
    return { ok: true, json: JSON.stringify(res.data) };
  }

  async deleteBusiness(req) {
    const err = this.checkAdmin(req, 'password', 'Неверный пароль');
    if (err) return err;
    const name = normBusinessName(String(this.getCore().settings().businessName || ''));
    const confirm = normBusinessName(req.confirm);
    if (!confirm || confirm !== name) return fail('Название бизнеса введено неточно', 'bad');
    this.forget();
    try {
      await this.ctx.storage.deleteAll();
    } finally {
      // Есть ли компания — пусть решит чтение базы: если удаление не прошло, данные на месте
      // и компания не должна выглядеть удалённой (иначе Worker освободил бы её логин)
      this.ready = null;
    }
    return { ok: true, data: { ok: true } };
  }

  // Забыл пароль: логин + код восстановления → новый пароль, старые входы сбрасываются, выдаётся новый код
  recover(params, ip) {
    try {
      params = params || {};
      // nobiz: Worker отдаст человеку общую ошибку, а сам проверит, не брошен ли логин в реестре
      if (!this.isReady()) return fail(BAD_RECOVERY, 'nobiz');
      ip = String(ip || 'local');
      const now = this.now();
      const core = this.getCore();
      const store = this.store;
      const ipList = recentFails(this.recoverIpFails, ip, now, RECOVER_IP_LIMIT.windowMs);
      const bizList = this.failList('fails_rec', now, RECOVER_BIZ_LIMIT.windowMs);
      if (ipList.length >= RECOVER_IP_LIMIT.max) return fail(waitText(RECOVER_IP_LIMIT.windowMs - (now - ipList[0])), 'limit');
      if (bizList.length >= RECOVER_BIZ_LIMIT.max) return fail(waitText(RECOVER_BIZ_LIMIT.windowMs - (now - bizList[0])), 'limit');

      const bad = validateNewPassword(params.newPassword);
      if (bad) return bad;
      const gate = this.authGate();
      if (gate) return gate;
      const loginOk = safeEqual(normLogin(params.login), core.adminLoginName());
      const code = normRecovery(params.recoveryCode);
      const hash = store.getPrivate('recoveryHash');
      const salt = store.getPrivate('recoverySalt');
      const codeOk = !!hash && !!salt && code.length === 12 && safeEqual(core.passwordHash(code, salt), hash);
      if (!loginOk || !codeOk) {
        ipList.push(now);
        this.recoverIpFails.set(ip, ipList.slice(-RECOVER_IP_LIMIT.max * 2));
        pruneMap(this.recoverIpFails, now, RECOVER_IP_LIMIT.windowMs);
        bizList.push(now);
        store.setPrivate('fails_rec', JSON.stringify(bizList.slice(-RECOVER_BIZ_LIMIT.max * 2)));
        return fail(BAD_RECOVERY, 'password');
      }
      // Новый пароль, снятые паузы, новый код и вход — одной транзакцией: сбой посреди записи
      // (лимит Cloudflare) не оставит половины — новый пароль при живых старых входах или мёртвый
      // старый код без нового. После отката работает всё прежнее: пароль, код и входы.
      let recoveryCode = '';
      let res = null;
      this.atomic(() => {
        core.setAdminPassword(params.newPassword); // версия админа растёт — старые входы выкинет
        // Снять паузы после неверных кодов и паролей (пишем, только если там что-то было)
        this.clearFails('fails_rec');
        this.clearFails('fails_a');
        this.clearFails('fails_pw');
        recoveryCode = this.setRecoveryCode();
        res = core.handle({ action: 'adminLogin', login: core.adminLoginName(), password: params.newPassword });
        if (!res.ok) throw new Error('adminLogin после восстановления: ' + res.error);
      });
      return { ok: true, data: { token: res.data.token, role: 'admin', name: res.data.name, recoveryCode } };
    } catch (e) {
      console.error('business.recover:', e);
      return errorOf(e);
    }
  }
}
