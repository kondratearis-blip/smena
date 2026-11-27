// Worker smena-api: облако «Смены» без Google-таблицы.
// Принимает POST /api (JSON текстом), проверяет адрес сайта (CORS), режет лишнее и раздаёт запросы:
// регистрация, вход админа и восстановление — через реестр (Registry), всё остальное — в объект компании (Business).
// Договор API — specs/002-cloud-mode/plan.md (C-API).

import { DurableObject } from 'cloudflare:workers';
import { RegistryLogic, MESSAGES, LOGIN_RE, ORPHAN_GRACE_MS, asText, ipKey, normBiz, normLogin, isBiz, isQuotaError, quotaFail } from './registry.js';
import { BusinessLogic, validateRegister, validateNewPassword } from './business.js';

/* ---------------- Durable Objects: тонкие обёртки над логикой ---------------- */

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.logic = new RegistryLogic(ctx, env);
  }
  create(login, ip) { return this.logic.create(login, ip); }
  release(biz) { return this.logic.release(biz); }
  resolve(login, ip, kind) { return this.logic.resolve(login, ip, kind); }
  refund(ip, kind) { return this.logic.refund(ip, kind); }
  countFail(ip, kind) { return this.logic.countFail(ip, kind); }
  pinGate(ip) { return this.logic.pinGate(ip); }
  ownerOf(login) { return this.logic.ownerOf(login); }
  dropOrphan(biz) { return this.logic.dropOrphan(biz); }
  claim(newLogin, biz, ip) { return this.logic.claim(newLogin, biz, ip); }
  unclaim(newLogin, biz) { return this.logic.unclaim(newLogin, biz); }
  keepOnly(biz, login) { return this.logic.keepOnly(biz, login); }
  drop(biz) { return this.logic.drop(biz); }
}

export class Business extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.logic = new BusinessLogic(ctx, env);
  }
  init(params) { return this.logic.init(params); }
  handle(req, ip) { return this.logic.handle(req, ip); }
  precheckAdmin(req) { return this.logic.precheckAdmin(req); }
  recover(params, ip) { return this.logic.recover(params, ip); }
  exists() { return this.logic.exists(); }
}

/* ---------------- HTTP ---------------- */

const ALLOWED_ORIGINS = ['https://smena-grafik.netlify.app', 'http://localhost:8880', 'http://127.0.0.1:8880'];
const PREVIEW_ORIGIN_RE = /^https:\/\/[a-z0-9-]+--smena-grafik\.netlify\.app$/; // адреса деплоев Netlify
const MAX_BODY = 64 * 1024;
const NOBIZ = { ok: false, error: MESSAGES.nobiz, code: 'nobiz' };

function originAllowed(origin) {
  return !!origin && (ALLOWED_ORIGINS.indexOf(origin) >= 0 || PREVIEW_ORIGIN_RE.test(origin));
}

function baseHeaders(request) {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Vary': 'Origin'
  });
  const origin = request.headers.get('Origin');
  if (originAllowed(origin)) h.set('Access-Control-Allow-Origin', origin);
  return h;
}

function json(request, body, status, extra) {
  const h = baseHeaders(request);
  if (extra) Object.keys(extra).forEach((k) => h.set(k, extra[k]));
  return new Response(JSON.stringify(body), { status: status || 200, headers: h });
}

function serverError() { return { ok: false, error: MESSAGES.server, code: 'server' }; }

// Готовое тело ответа (выгрузка всех данных): Worker его не разбирает и не собирает заново
class RawJson {
  constructor(text) { this.text = text; }
}

// Многошаговые действия (регистрация, смена логина, удаление) доделываем, даже если человек закрыл страницу:
// иначе между вызовами объектов логин остался бы занятым за компанией без данных
function keepAlive(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(promise.catch(() => {}));
  return promise;
}

// Тело не больше 64 КБ: читаем потоком и бросаем, как только перевалило
async function readBody(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      try { await reader.cancel(); } catch (e) { /* поток уже закрыт */ }
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  parts.forEach((p) => { all.set(p, off); off += p.byteLength; });
  return new TextDecoder().decode(all);
}

// Поля с «_» клиент задавать не может (_ip, _biz и т. п.)
function stripPrivate(obj) {
  const out = {};
  Object.keys(obj).forEach((k) => { if (k.charAt(0) !== '_') out[k] = obj[k]; });
  return out;
}

function stubOf(ns, name) {
  return typeof ns.getByName === 'function' ? ns.getByName(name) : ns.get(ns.idFromName(name));
}
function registry(env) { return stubOf(env.REGISTRY, 'registry'); }
function business(env, biz) { return stubOf(env.BUSINESS, biz); }

function withBiz(res, biz) {
  if (res && res.ok) res.data = Object.assign({ biz }, res.data);
  return res;
}

/* ---------------- Действия ---------------- */

// Освободить логины компании в реестре. Данные компании к этому моменту уже стёрты (или не созданы),
// поэтому при сбое связи пробуем ещё раз: иначе логин остался бы занятым до самоочистки (dropOrphan).
async function dropInRegistry(env, biz, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await registry(env).drop(biz);
      if (r && r.ok) return true;
      console.error(label, 'попытка', attempt, r && r.code);
      if (r && r.code === 'quota') return false; // лимит записей до 00:00 UTC — повторять сейчас бесполезно
    } catch (e) { console.error(label, 'попытка', attempt, e); }
  }
  return false;
}

// Логин занят компанией без данных (регистрация оборвалась или удаление не освободило логин) и старше
// ORPHAN_GRACE_MS — освободить. Объект компании уже ответил «нет данных», реестр ещё раз проверяет возраст.
async function dropOrphan(env, biz, createdAt) {
  if (!biz || !createdAt || Date.now() - Number(createdAt) < ORPHAN_GRACE_MS) return false;
  try {
    const r = await registry(env).dropOrphan(biz);
    return !!(r && r.ok && r.dropped);
  } catch (e) {
    console.error('dropOrphan', e);
    return false;
  }
}

// Регистрация ответила «занят»: если логин держит брошенная компания — освободить (только для Worker,
// наружу ничего не уходит: человек видит либо «занят», либо готовый кабинет)
async function healTakenLogin(env, login) {
  try {
    const o = await registry(env).ownerOf(login);
    if (!o || !o.ok || !o.biz || !o.createdAt || Date.now() - Number(o.createdAt) < ORPHAN_GRACE_MS) return false;
    const b = await business(env, o.biz).exists();
    if (!b || !b.ok || b.exists) return false;
    return await dropOrphan(env, o.biz, o.createdAt);
  } catch (e) {
    console.error('healTakenLogin', e);
    return false;
  }
}

async function register(req, env, ip) {
  const v = validateRegister(req);
  if (!v.ok) return v;
  let reg = await registry(env).create(v.login, ip);
  if (!reg.ok && reg.code === 'taken' && await healTakenLogin(env, v.login)) reg = await registry(env).create(v.login, ip);
  if (!reg.ok) return reg;
  let init = null;
  try {
    init = await business(env, reg.biz).init({ businessName: v.businessName, login: v.login, password: v.password, tzOffset: v.tzOffset });
  } catch (e) {
    console.error('register: init', e);
    if (isQuotaError(e)) init = quotaFail();
  }
  if (!init || !init.ok) {
    await dropInRegistry(env, reg.biz, 'register: release');
    return init && init.code !== 'server' ? init : serverError();
  }
  return withBiz(init, reg.biz);
}

// Удачный вход возвращает попытку, которую реестр посчитал заранее (resolve, pinGate). Сбой — не беда:
// в счётчике останется лишняя попытка, а вход уже состоялся.
async function refund(env, ip, kind) {
  try { await registry(env).refund(ip, kind); } catch (e) { console.error('refund', e); }
}

async function adminLogin(req, env, ip) {
  const wrong = { ok: false, error: 'Неверный логин или пароль', code: 'password' };
  // resolve сразу считает попытку в лимите адреса (параллельные запросы его не обойдут)
  const r = await registry(env).resolve(req.login, ip);
  if (!r.ok) return r.code === 'unknown' ? wrong : r;
  const res = await business(env, r.biz).handle({ action: 'adminLogin', login: asText(req.login), password: asText(req.password) }, ip);
  if (res.ok) await refund(env, ip);
  if (!res.ok && res.code === 'nobiz') {
    await dropOrphan(env, r.biz, r.createdAt);
    return wrong;
  }
  return withBiz(res, r.biz);
}

async function recover(req, env, ip) {
  const wrong = { ok: false, error: 'Неверный логин или код восстановления', code: 'password' };
  // Пароль проверяем до реестра: ответ одинаковый для любого логина
  const bad = validateNewPassword(req.newPassword);
  if (bad) return bad;
  const r = await registry(env).resolve(req.login, ip, 'recover');
  if (!r.ok) return r.code === 'unknown' ? wrong : r;
  const res = await business(env, r.biz).recover({ login: req.login, recoveryCode: req.recoveryCode, newPassword: req.newPassword }, ip);
  if (res.ok) await refund(env, ip, 'recover');
  if (!res.ok && res.code === 'nobiz') {
    await dropOrphan(env, r.biz, r.createdAt);
    return wrong;
  }
  return withBiz(res, r.biz);
}

// Вход сотрудника по коду: лимит попыток с адреса по всем компаниям (20 за 15 минут) — в реестре,
// поверх паузы ядра по компании. pinGate сразу считает попытку, удачный вход её возвращает.
// Сотрудник вводит код редко (токен живёт 60 дней), лишние запросы к реестру дёшевы.
async function workerLogin(req, env, ip, biz) {
  const gate = await registry(env).pinGate(ip);
  if (!gate.ok) return gate;
  const res = await business(env, biz).handle(req, ip);
  if (res.ok) await refund(env, ip, 'pin');
  return res;
}

// Отказы объекта компании, после которых ядро точно ничего не записало: только тогда занятый логин
// можно вернуть. При 'server', 'quota' и исключении исход неизвестен (ядро могло успеть сменить логин) —
// лишний логин той же компании безвреден, его уберёт следующая удачная смена (keepOnly).
const NOTHING_CHANGED = { auth: 1, password: 1, limit: 1, bad: 1, nobiz: 1, throttle: 1 };

// Смена логина: проверить поля → проверить токен и текущий пароль → занять новый в реестре → ядро →
// оставить только новый (или вернуть занятый). Без проверки до claim ответ «Этот логин уже занят»
// позволял бы без входа и без лимитов перебирать чужие логины.
async function changeCredentials(req, env, ip, biz) {
  // Поля только текстом: ядро должно увидеть ровно то, что Worker проверил и занял в реестре
  // (массив ['x'] иначе стал бы у ядра логином «x» мимо реестра)
  req = Object.assign({}, req, { newLogin: asText(req.newLogin), newPassword: asText(req.newPassword), oldPassword: asText(req.oldPassword) });
  const newLogin = normLogin(req.newLogin);
  // Все проверки данных — до реестра и до ядра
  if (newLogin && !LOGIN_RE.test(newLogin)) return { ok: false, error: MESSAGES.badLogin, code: 'bad' };
  if (req.newPassword) {
    const bad = validateNewPassword(req.newPassword);
    if (bad) return bad;
  }
  const reg = registry(env);
  let claimed = false;
  if (newLogin) {
    const pre = await business(env, biz).precheckAdmin({ token: req.token, oldPassword: req.oldPassword });
    if (!pre.ok) return pre;
    // Ответ «занят» реестр считает в лимит адреса и компании (как при регистрации)
    const c = await reg.claim(newLogin, biz, ip);
    if (!c.ok) return c;
    claimed = !!c.claimed;
  }
  // Исключение здесь не перехватываем и логин не возвращаем: ядро могло успеть его сменить
  const res = await business(env, biz).handle(req, ip);
  if (res.ok) {
    if (newLogin) {
      try {
        const k = await reg.keepOnly(biz, res.data.login);
        if (!k.ok) console.error('changeCredentials: keepOnly', biz, k.code);
      } catch (e) {
        // Смена уже состоялась: оба логина ведут в компанию, лишний уберёт следующая смена
        console.error('changeCredentials: keepOnly', biz, e);
      }
    }
  } else if (claimed && NOTHING_CHANGED[res.code]) {
    try { await reg.unclaim(newLogin, biz); } catch (e) { console.error('changeCredentials: unclaim', biz, e); }
  }
  return res;
}

async function route(req, env, ip, ctx) {
  const action = req.action;
  if (typeof action !== 'string' || !action || action.length > 40) return { ok: false, error: 'Неизвестное действие', code: 'bad' };
  if (action === 'register') return keepAlive(ctx, register(req, env, ip));
  if (action === 'adminLogin') return adminLogin(req, env, ip);
  if (action === 'recover') return recover(req, env, ip);

  const biz = normBiz(req.biz);
  if (!isBiz(biz)) return NOBIZ;
  const payload = Object.assign({}, req);
  delete payload.biz;
  if (action === 'changeCredentials') return keepAlive(ctx, changeCredentials(payload, env, ip, biz));
  if (action === 'login') return workerLogin(payload, env, ip, biz);
  if (action === 'deleteBusiness') {
    // Удаление и освобождение логина — одним заданием, которое доживёт до конца и при закрытой странице
    return keepAlive(ctx, (async () => {
      const del = await business(env, biz).handle(payload, ip);
      if (del.ok) await dropInRegistry(env, biz, 'deleteBusiness: drop');
      return del;
    })());
  }
  const res = await business(env, biz).handle(payload, ip);
  if (action === 'exportAll' && res.ok && typeof res.json === 'string') return new RawJson('{"ok":true,"data":' + res.json + '}');
  if (action === 'info') return withBiz(res, biz);
  return res;
}

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const origin = request.headers.get('Origin');

  if (request.method === 'OPTIONS') {
    const h = baseHeaders(request);
    h.delete('Content-Type');
    if (originAllowed(origin)) {
      h.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
      h.set('Access-Control-Allow-Headers', 'Content-Type');
      h.set('Access-Control-Max-Age', '86400');
    }
    return new Response(null, { status: 204, headers: h });
  }
  if (path === '/') {
    if (request.method === 'GET') return json(request, { ok: true, name: 'smena-api' });
    return json(request, { ok: false, error: 'Метод не поддерживается', code: 'bad' }, 405, { Allow: 'GET, OPTIONS' });
  }
  if (path !== '/api') return json(request, { ok: false, error: 'Не найдено', code: 'bad' }, 404);
  if (request.method !== 'POST') return json(request, { ok: false, error: 'Метод не поддерживается', code: 'bad' }, 405, { Allow: 'POST, OPTIONS' });
  // Браузер с чужого сайта: ответ он всё равно не прочитает, поэтому и не выполняем
  if (origin && !originAllowed(origin)) return json(request, { ok: false, error: 'Запросы принимаются только с сайта «Смены»', code: 'bad' }, 403);

  const text = await readBody(request);
  if (text === null) return json(request, { ok: false, error: 'Слишком большой запрос', code: 'bad' }, 413);
  let req;
  try { req = JSON.parse(text); } catch (e) { req = null; }
  if (!req || typeof req !== 'object' || Array.isArray(req)) return json(request, { ok: false, error: 'Неверный запрос', code: 'bad' });

  const ip = ipKey(request.headers.get('CF-Connecting-IP'));
  const res = await route(stripPrivate(req), env, ip, ctx);
  if (res instanceof RawJson) return new Response(res.text, { status: 200, headers: baseHeaders(request) });
  return json(request, res);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (e) {
      console.error('smena-api:', e && e.stack ? e.stack : e);
      // Кончился бесплатный лимит Cloudflare (в том числе запросов к объектам) — честный ответ без «попробуйте ещё раз»
      return json(request, isQuotaError(e) ? quotaFail() : serverError());
    }
  }
};
