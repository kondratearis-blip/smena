// Реестр «Смены» (один Durable Object на весь сервис): логин администратора → код компании,
// выданные коды компаний и счётчики ограничений (регистрации, неизвестные логины).
// Логика — обычный класс над ctx.storage.sql, обёртка DurableObject — в index.js.
// Методы не бросают ошибок наружу, а возвращают { ok: true, … } или { ok: false, error, code }.

export const BIZ_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const BIZ_RE = /^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/;
export const LOGIN_RE = /^[a-zа-яё0-9._@-]{3,32}$/;
export const RESERVED_LOGINS = { demo: 1, admin: 1 };

export const MESSAGES = {
  badLogin: 'Логин — от 3 до 32 символов: буквы, цифры, точка, дефис, _ или @',
  taken: 'Этот логин уже занят',
  regLimit: 'Слишком много регистраций, попробуйте завтра',
  regCheckLimit: 'Слишком много попыток регистрации, попробуйте завтра',
  nobiz: 'Компания не найдена. Проверьте код компании.',
  server: 'Ошибка на сервере. Попробуйте ещё раз.',
  // Кончился бесплатный лимит Cloudflare (записи, место): повторять сразу бесполезно, лимит обновляется в 00:00 UTC
  quota: 'Сервис временно перегружен. Попробуйте позже — лимит обновляется в 06:00 по Бишкеку.',
  pinLimit: 'Слишком много неверных кодов с этой сети (Wi-Fi или мобильный интернет). Попробуйте через '
};

// Лимиты: окно фиксированное, строка в limits появляется только когда есть что считать
export const LIMITS = {
  regIp: { max: 5, windowMs: 86400000 }, // регистраций в сутки с адреса
  regAll: { max: 500, windowMs: 86400000 }, // регистраций в сутки всего
  // регистраций в сутки из одной сети IPv6 /48: у абонента или в бесплатном туннеле бывает
  // целая /48 (65 536 сетей /64), иначе один человек выбрал бы весь общий лимит
  regP48: { max: 15, windowMs: 86400000 },
  // ответов «логин занят» в сутки с адреса: иначе регистрация — бесплатная проверка, какие логины есть
  regTakenIp: { max: 20, windowMs: 86400000 },
  // попыток входа админа в час с адреса: неизвестный логин, неверный пароль или код восстановления.
  // Считается каждая попытка сразу в resolve (одним синхронным вызовом — параллельные запросы лимит не обойдут),
  // удачный вход возвращает свою попытку (refund) — в счётчике остаются только неудачи
  unknownIp: { max: 30, windowMs: 3600000 },
  recoverIp: { max: 10, windowMs: 3600000 }, // попыток восстановления в час с адреса (так же, с возвратом)
  pinIp: { max: 20, windowMs: 15 * 60000 } // попыток входа по коду сотрудника за 15 минут с адреса (по всем компаниям, с возвратом)
};
// Почему в реестре, а не в памяти объекта компании: объект без WebSocket засыпает через ~10 секунд
// простоя и теряет память, поэтому счётчик в памяти медленный перебор не остановил бы.

// Ошибка бесплатного лимита Cloudflare или переполненного хранилища (запись отклонена, чтение работает)
const QUOTA_RE = /exceeded allowed|free tier|sqlite_full|database or disk is full|storage quota|quota exceeded|exceeded[^.]*quota/i;
export function isQuotaError(e) {
  const msg = e && typeof e === 'object' ? String(e.message || '') : String(e || '');
  return QUOTA_RE.test(msg);
}
export function quotaFail() { return { ok: false, error: MESSAGES.quota, code: 'quota' }; }

// Сколько ждать, пока объект компании без данных считается брошенным (регистрация не довелась
// или удаление не освободило логин): за это время любая живая регистрация успевает закончиться
export const ORPHAN_GRACE_MS = 10 * 60000;

// Поле запроса как текст: строка или число, всё остальное (объекты, массивы) — пустая строка.
// String() у объекта с испорченным toString бросает ошибку — такой запрос должен получать «неверные данные», а не сбой.
export function asText(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && isFinite(v)) return String(v);
  return '';
}
// Логин — как в ядре: без учёта регистра и пробелов по краям
export function normLogin(login) {
  return asText(login).trim().toLowerCase();
}
// Код компании: нижний регистр, без пробелов и дефисов (K7M-2QD → k7m2qd)
export function normBiz(code) {
  return asText(code).toLowerCase().replace(/[\s-]/g, '');
}
export function isBiz(code) { return BIZ_RE.test(code); }

// Адрес клиента для лимитов. IPv6 считаем по сети /64: у абонента обычно целая /64,
// и адреса внутри неё меняются бесплатно — иначе любой лимит «с адреса» обходился бы сменой адреса.
export function ipKey(raw) {
  const ip = String(raw || '').trim().toLowerCase();
  if (!ip) return 'local';
  if (ip.indexOf(':') < 0) return ip;
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/); // IPv4 внутри IPv6
  if (mapped) return mapped[1];
  const halves = ip.split('::');
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return ip;
  const groups = head.concat(new Array(fill).fill('0'), tail);
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':') + '::/64';
}

// Сеть /48 из ключа IPv6 ('2001:db8:1:2::/64' → '2001:db8:1'); у IPv4 и прочего — ''
export function p48Of(key) {
  const m = String(key || '').match(/^([0-9a-f]{1,4}:[0-9a-f]{1,4}:[0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/);
  return m ? m[1] : '';
}

function fail(error, code) { return { ok: false, error, code }; }

export function waitText(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  return 'Слишком много неверных попыток. Попробуйте через ' + min + ' мин.';
}

function defaultRandomBytes(n) { return Array.from(crypto.getRandomValues(new Uint8Array(n))); }

export class RegistryLogic {
  /**
   * ctx — как у Durable Object: ctx.storage.sql и ctx.storage.transactionSync.
   * opts.now, opts.randomBytes — для тестов.
   */
  constructor(ctx, env, opts) {
    opts = opts || {};
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.now = opts.now || (() => Date.now());
    this.randomBytes = opts.randomBytes || defaultRandomBytes;
    this.lastCleanup = 0;
    // Реестр нужен при каждом обращении, поэтому таблицы создаём сразу (IF NOT EXISTS ничего не переписывает)
    this.sql.exec('CREATE TABLE IF NOT EXISTS logins (login TEXT PRIMARY KEY, biz TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS businesses (biz TEXT PRIMARY KEY, createdAt INTEGER NOT NULL, deletedAt INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, resetAt INTEGER NOT NULL)');
  }

  tx(fn) {
    const storage = this.ctx.storage;
    return typeof storage.transactionSync === 'function' ? storage.transactionSync(fn) : fn();
  }

  // Кончился лимит записей Cloudflare — ответ 'quota' вместо исключения. Вход при этом закрыт:
  // попытка, которую нельзя посчитать, дальше не идёт
  guard(fn) {
    try {
      return fn();
    } catch (e) {
      if (isQuotaError(e)) { console.error('registry: лимит записей', e && e.message); return quotaFail(); }
      throw e;
    }
  }

  // Посчитать попытку входа до проверки секрета. Не записалось (любая ошибка записи) — вход закрыт
  // с ответом 'quota' (договор C1): попытку, которую нельзя посчитать, дальше не пускаем.
  // Возвращает null, если записалось, иначе готовый ответ.
  countAttempt(fn) {
    try {
      this.tx(fn);
      return null;
    } catch (e) {
      console.error('registry: попытку входа не записать, вход закрыт:', e && e.message);
      return quotaFail();
    }
  }

  loginBiz(login) {
    const rows = this.sql.exec('SELECT biz FROM logins WHERE login = ?', login).toArray();
    return rows.length ? String(rows[0].biz) : null;
  }

  bizRow(biz) {
    const rows = this.sql.exec('SELECT biz, createdAt, deletedAt FROM businesses WHERE biz = ?', biz).toArray();
    return rows.length ? rows[0] : null;
  }

  isActiveBiz(biz) {
    const row = this.bizRow(biz);
    return !!row && (row.deletedAt === null || row.deletedAt === undefined);
  }

  /* ----- счётчики ----- */
  limitState(key, now) {
    const rows = this.sql.exec('SELECT count, resetAt FROM limits WHERE key = ?', key).toArray();
    if (!rows.length || Number(rows[0].resetAt) <= now) return { count: 0, resetAt: 0 };
    return { count: Number(rows[0].count), resetAt: Number(rows[0].resetAt) };
  }

  bump(key, lim, now) {
    const st = this.limitState(key, now);
    const count = st.count + 1;
    const resetAt = st.count ? st.resetAt : now + lim.windowMs;
    this.sql.exec(
      'INSERT INTO limits (key, count, resetAt) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, resetAt = excluded.resetAt',
      key, count, resetAt
    );
    this.cleanup(now);
  }

  // Вернуть одну попытку (удачный вход): в счётчике остаются только неудачи
  unbump(key, now) {
    const st = this.limitState(key, now);
    if (st.count > 0) this.sql.exec('UPDATE limits SET count = ? WHERE key = ?', st.count - 1, key);
  }

  // Старые счётчики удаляем не чаще раза в час
  cleanup(now) {
    if (now - this.lastCleanup < 3600000) return;
    this.lastCleanup = now;
    this.sql.exec('DELETE FROM limits WHERE resetAt <= ?', now);
  }

  newBizCode() {
    for (let tries = 0; tries < 50; tries++) {
      let code = '';
      while (code.length < 6) {
        const bytes = this.randomBytes(12);
        for (let i = 0; i < bytes.length && code.length < 6; i++) {
          // 248 = 31 × 8: отбрасываем хвост, чтобы все символы выпадали одинаково часто
          if (bytes[i] < 248) code += BIZ_ALPHABET[bytes[i] % BIZ_ALPHABET.length];
        }
      }
      if (!this.bizRow(code)) return code; // удалённые коды тоже лежат в businesses и повторно не выдаются
    }
    throw new Error('Не удалось подобрать свободный код компании');
  }

  /* ----- RPC ----- */

  // Новый кабинет: занять логин и выдать код компании
  create(login, ip) {
    return this.guard(() => {
      const now = this.now();
      login = normLogin(login);
      ip = String(ip || 'local');
      if (!LOGIN_RE.test(login)) return fail(MESSAGES.badLogin, 'bad');
      const regKey = 'reg:ip:' + ip;
      const p48 = p48Of(ip);
      const p48Key = p48 ? 'reg:p48:' + p48 : '';
      const takenKey = 'regchk:ip:' + ip;
      if (this.limitState(regKey, now).count >= LIMITS.regIp.max) return fail(MESSAGES.regLimit, 'limit');
      if (this.limitState('reg:all', now).count >= LIMITS.regAll.max) return fail(MESSAGES.regLimit, 'limit');
      if (p48Key && this.limitState(p48Key, now).count >= LIMITS.regP48.max) return fail(MESSAGES.regLimit, 'limit');
      if (this.limitState(takenKey, now).count >= LIMITS.regTakenIp.max) return fail(MESSAGES.regCheckLimit, 'limit');
      if (RESERVED_LOGINS[login] || this.loginBiz(login)) {
        this.bump(takenKey, LIMITS.regTakenIp, now);
        return fail(MESSAGES.taken, 'taken');
      }
      const biz = this.newBizCode();
      this.tx(() => {
        this.sql.exec('INSERT INTO businesses (biz, createdAt, deletedAt) VALUES (?, ?, NULL)', biz, now);
        this.sql.exec('INSERT INTO logins (login, biz) VALUES (?, ?)', login, biz);
        this.bump(regKey, LIMITS.regIp, now);
        this.bump('reg:all', LIMITS.regAll, now);
        if (p48Key) this.bump(p48Key, LIMITS.regP48, now);
      });
      return { ok: true, biz };
    });
  }

  // Для Worker (наружу не уходит): чей логин и когда создана компания — проверить, не брошен ли он
  ownerOf(login) {
    login = normLogin(login);
    const biz = login ? this.loginBiz(login) : null;
    if (!biz) return { ok: true, biz: null, createdAt: null };
    const row = this.bizRow(biz);
    return { ok: true, biz, createdAt: row ? Number(row.createdAt) : null };
  }

  // Компания без данных (регистрация оборвалась между реестром и объектом компании или удаление
  // не освободило логин): освободить логины, если ей больше ORPHAN_GRACE_MS. Объект компании
  // к этому моменту уже ответил «нет такой компании» — Worker спрашивает его до вызова.
  dropOrphan(biz) {
    return this.guard(() => {
      const row = this.bizRow(String(biz || ''));
      if (!row || (row.deletedAt !== null && row.deletedAt !== undefined)) return { ok: true, dropped: false };
      if (this.now() - Number(row.createdAt) < ORPHAN_GRACE_MS) return { ok: true, dropped: false };
      this.dropRows(biz, this.now());
      console.error('registry: освобождены логины брошенной компании', biz);
      return { ok: true, dropped: true };
    });
  }

  // Кабинет не создался — освободить логин; код компании помечаем удалённым и больше не выдаём
  release(biz) {
    return this.drop(biz);
  }

  // Найти компанию по логину и сразу посчитать попытку в лимите адреса — одним синхронным вызовом,
  // поэтому пачка параллельных запросов не проскочит мимо лимита. Удачный вход вернёт попытку (refund).
  // kind = 'recover' — восстановление пароля: дополнительно свой лимит адреса (10 в час).
  // createdAt — когда создана компания (Worker по нему решает, не брошен ли логин).
  resolve(login, ip, kind) {
    return this.guard(() => {
      const now = this.now();
      login = normLogin(login);
      ip = String(ip || 'local');
      const key = 'unk:ip:' + ip;
      const st = this.limitState(key, now);
      // Лимит исчерпан — отказываем всем логинам с адреса, чтобы не выдать, какие логины существуют
      if (st.count >= LIMITS.unknownIp.max) return fail(waitText(st.resetAt - now), 'limit');
      if (kind === 'recover') {
        const rs = this.limitState('rec:ip:' + ip, now);
        if (rs.count >= LIMITS.recoverIp.max) return fail(waitText(rs.resetAt - now), 'limit');
      }
      const biz = login ? this.loginBiz(login) : null;
      const counted = this.countAttempt(() => {
        this.bump(key, LIMITS.unknownIp, now);
        if (kind === 'recover') this.bump('rec:ip:' + ip, LIMITS.recoverIp, now);
      });
      if (counted) return counted;
      if (!biz) return fail('Неверный логин или пароль', 'unknown');
      const row = this.bizRow(biz);
      return { ok: true, biz, login, createdAt: row ? Number(row.createdAt) : null };
    });
  }

  // Удачный вход: вернуть попытку, посчитанную в resolve (kind как там) или в pinGate (kind = 'pin')
  refund(ip, kind) {
    return this.guard(() => {
      const now = this.now();
      ip = String(ip || 'local');
      this.tx(() => {
        if (kind === 'pin') { this.unbump('pin:ip:' + ip, now); return; }
        this.unbump('unk:ip:' + ip, now);
        if (kind === 'recover') this.unbump('rec:ip:' + ip, now);
      });
      return { ok: true };
    });
  }

  // Посчитать неудачу вручную (Worker сейчас считает попытки в resolve и pinGate, этот метод — для обслуживания и тестов):
  //  - без kind: неверный пароль админа — в тот же счётчик адреса, что и неизвестные логины;
  //  - 'recover': неверный код восстановления — туда же и в лимит восстановления с адреса;
  //  - 'pin': неверный код сотрудника — отдельный счётчик (опечатки сотрудников не закрывают вход админу).
  countFail(ip, kind) {
    return this.guard(() => {
      const now = this.now();
      ip = String(ip || 'local');
      this.tx(() => {
        if (kind === 'pin') {
          this.bump('pin:ip:' + ip, LIMITS.pinIp, now);
          return;
        }
        this.bump('unk:ip:' + ip, LIMITS.unknownIp, now);
        if (kind === 'recover') this.bump('rec:ip:' + ip, LIMITS.recoverIp, now);
      });
      return { ok: true };
    });
  }

  // Перед входом сотрудника по коду: не исчерпан ли лимит адреса, и сразу посчитать попытку
  // (тем же синхронным вызовом). Удачный вход вернёт её (refund с kind = 'pin').
  pinGate(ip) {
    return this.guard(() => {
      const now = this.now();
      const key = 'pin:ip:' + String(ip || 'local');
      const st = this.limitState(key, now);
      if (st.count >= LIMITS.pinIp.max) {
        return fail(MESSAGES.pinLimit + Math.max(1, Math.ceil((st.resetAt - now) / 60000)) + ' мин.', 'limit');
      }
      const counted = this.countAttempt(() => this.bump(key, LIMITS.pinIp, now));
      if (counted) return counted;
      return { ok: true };
    });
  }

  // Смена логина: сначала занимаем новый (вход по старому работает, пока ядро не согласится).
  // Ответ «логин занят» считается в тот же суточный лимит адреса, что и при регистрации (и отдельно
  // на компанию): иначе свой кабинет стал бы бесплатной проверкой, какие логины существуют.
  claim(newLogin, biz, ip) {
    return this.guard(() => {
      const now = this.now();
      newLogin = normLogin(newLogin);
      ip = String(ip || 'local');
      if (!LOGIN_RE.test(newLogin)) return fail(MESSAGES.badLogin, 'bad');
      const ipKeyName = 'regchk:ip:' + ip;
      const bizKeyName = 'regchk:biz:' + String(biz || '');
      if (this.limitState(ipKeyName, now).count >= LIMITS.regTakenIp.max ||
          this.limitState(bizKeyName, now).count >= LIMITS.regTakenIp.max) return fail(MESSAGES.regCheckLimit, 'limit');
      const owner = RESERVED_LOGINS[newLogin] ? '' : this.loginBiz(newLogin);
      if (owner === biz) return { ok: true, claimed: false, login: newLogin };
      if (RESERVED_LOGINS[newLogin] || owner) {
        this.tx(() => {
          this.bump(ipKeyName, LIMITS.regTakenIp, now);
          this.bump(bizKeyName, LIMITS.regTakenIp, now);
        });
        return fail(MESSAGES.taken, 'taken');
      }
      if (!this.isActiveBiz(biz)) return fail(MESSAGES.nobiz, 'nobiz');
      this.sql.exec('INSERT INTO logins (login, biz) VALUES (?, ?)', newLogin, biz);
      return { ok: true, claimed: true, login: newLogin };
    });
  }

  // Ядро отказало — вернуть занятый логин. Последний логин компании не удаляем никогда:
  // при гонке двух смен он может оказаться тем, которым ядро уже пользуется.
  unclaim(newLogin, biz) {
    return this.guard(() => {
      this.sql.exec(
        'DELETE FROM logins WHERE login = ? AND biz = ? AND (SELECT COUNT(*) FROM logins WHERE biz = ?) > 1',
        normLogin(newLogin), biz, biz
      );
      return { ok: true };
    });
  }

  // Ядро сменило логин — у компании остаётся только он
  keepOnly(biz, login) {
    return this.guard(() => {
      login = normLogin(login);
      const owner = this.loginBiz(login);
      if (owner && owner !== biz) {
        console.error('registry.keepOnly: логин принадлежит другой компании', biz);
        return fail(MESSAGES.server, 'server');
      }
      this.tx(() => {
        if (!owner) this.sql.exec('INSERT INTO logins (login, biz) VALUES (?, ?)', login, biz);
        this.sql.exec('DELETE FROM logins WHERE biz = ? AND login <> ?', biz, login);
      });
      return { ok: true };
    });
  }

  // Кабинет удалён: логины свободны, код компании помечен удалённым навсегда
  drop(biz) {
    return this.guard(() => {
      this.dropRows(biz, this.now());
      return { ok: true };
    });
  }

  dropRows(biz, now) {
    this.tx(() => {
      this.sql.exec('DELETE FROM logins WHERE biz = ?', biz);
      this.sql.exec('UPDATE businesses SET deletedAt = ? WHERE biz = ?', now, biz);
    });
  }
}
