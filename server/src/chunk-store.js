// Хранилище ядра «Смены» в SQLite Durable Object.
// Строки таблиц лежат блоками «таблица × месяц × корзина» (контракт C-STORE): компания читается
// десятками строк SQLite, а одно действие пишет 1–3 строки — так мы укладываемся в бесплатные лимиты.
// Модуль чистый: получает объект sql с методом exec (как ctx.storage.sql) и функцию транзакции,
// поэтому проверяется в Node без Cloudflare.

export const MAX_CHUNK_BYTES = 1900000; // строка SQLite в Durable Object — до 2 МБ
export const TOO_BIG_MESSAGE = 'Слишком много данных за месяц';

const TABLES = { staff: 1, shifts: 1, entries: 1, adjustments: 1, settings: 1 };
const DATED = { shifts: 1, entries: 1, adjustments: 1 }; // таблицы с полем date
const BUCKETS = 4;

const SELECT_TABLE = 'SELECT key, data FROM chunks WHERE key >= ? AND key < ?';
const UPSERT_CHUNK = 'INSERT INTO chunks (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data';
const DELETE_CHUNK = 'DELETE FROM chunks WHERE key = ?';
const SELECT_PRIV = 'SELECT key, value FROM priv';
const UPSERT_PRIV = 'INSERT INTO priv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

export const SCHEMA_SQL = [
  'CREATE TABLE IF NOT EXISTS chunks (key TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS priv (key TEXT PRIMARY KEY, value TEXT NOT NULL)'
];

export function createTables(sql) {
  SCHEMA_SQL.forEach((q) => sql.exec(q));
}

// Ошибка в формате ядра: ядро вернёт её клиенту как { ok: false, error, code }
function AppError(message, code) { this.message = message; this.code = code || 'bad'; this.isApp = true; }

// Корзина — простой хеш id по модулю 4: месяц табеля делится на 4 блока поменьше
export function bucketOf(id) {
  const s = String(id === undefined || id === null ? '' : id);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % BUCKETS;
}

// Ключ блока: <таблица>|<YYYY-MM из поля date или '_'>|<корзина>
export function chunkKey(table, row) {
  if (!DATED[table]) return table + '|_|0';
  const date = String(row.date || '');
  const month = /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : '_';
  return table + '|' + month + '|' + bucketOf(row.id);
}

// Длина строки в байтах UTF-8 (так SQLite считает размер строки)
export function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xe000) n += 2; // половинка суррогатной пары: пара = 4 байта
    else n += 3;
  }
  return n;
}

// Строка наружу: без _q и замороженная. Ядро строки из all() не меняет (новые значения собирает
// через Object.assign({}, …)), поэтому одну замороженную копию можно отдавать много раз;
// попытка изменить её в ядре (strict mode) бросит ошибку, а не испортит кеш.
function strip(row) {
  const out = Object.assign({}, row);
  delete out._q;
  return Object.freeze(out);
}
// Служебные поля (с «_») храним только свои: _q — порядок вставки
function clean(row) {
  const out = {};
  Object.keys(row || {}).forEach((k) => { if (k.charAt(0) !== '_') out[k] = row[k]; });
  return out;
}

/**
 * sql — объект с exec(query, ...bindings) → курсор с toArray() (ctx.storage.sql).
 * options.transaction(fn) — атомарная запись (ctx.storage.transactionSync); по умолчанию просто fn().
 * options.maxChunkBytes — предел блока (для тестов).
 */
export function createChunkStore(sql, options) {
  options = options || {};
  const transaction = options.transaction || ((fn) => fn());
  const maxBytes = options.maxChunkBytes || MAX_CHUNK_BYTES;

  let tables = {}; // имя → { rows: [...] по _q, maxQ }
  // имя → замороженный массив строк без _q (то, что отдаёт all). Сбрасывается при любой записи в таблицу:
  // ядро зовёт all() по нескольку раз за запрос, и копировать всю историю каждый раз — лишний процессор
  let views = {};
  let priv = null; // ключ → значение
  const dirty = new Set();
  let depth = 0;
  const stats = { rowsRead: 0, rowsWritten: 0, flushes: 0 };

  function checkTable(t) {
    if (!TABLES[t]) throw new Error('Неизвестная таблица: ' + t);
  }

  function load(t) {
    checkTable(t);
    if (tables[t]) return tables[t];
    const chunks = sql.exec(SELECT_TABLE, t + '|', t + '}').toArray(); // '}' идёт сразу за '|'
    stats.rowsRead += chunks.length;
    const rows = [];
    let maxQ = 0;
    chunks.forEach((ch) => {
      let list;
      try { list = JSON.parse(ch.data); } catch (e) { throw new Error('Испорчен блок ' + ch.key); }
      if (!Array.isArray(list)) throw new Error('Испорчен блок ' + ch.key);
      list.forEach((r) => {
        if (!r || typeof r !== 'object') return;
        if (typeof r._q !== 'number') r._q = 0;
        if (r._q > maxQ) maxQ = r._q;
        rows.push(r);
      });
    });
    rows.sort((a, b) => a._q - b._q);
    tables[t] = { rows, maxQ };
    return tables[t];
  }

  function mark(t, row) { dirty.add(chunkKey(t, row)); views[t] = null; }
  function afterWrite() { if (depth === 0) flush(); }

  function flush() {
    if (!dirty.size) return;
    const ops = [];
    let tooBig = false;
    dirty.forEach((key) => {
      const t = key.slice(0, key.indexOf('|'));
      const rows = tables[t] ? tables[t].rows.filter((r) => chunkKey(t, r) === key) : [];
      if (!rows.length) { ops.push({ key, data: null }); return; }
      const data = JSON.stringify(rows);
      if (utf8Length(data) > maxBytes) tooBig = true;
      ops.push({ key, data });
    });
    if (tooBig) {
      // Ничего не пишем, а кеш сбрасываем: следующее чтение возьмёт то, что реально лежит в базе
      dirty.clear();
      tables = {};
      views = {};
      throw new AppError(TOO_BIG_MESSAGE, 'bad');
    }
    try {
      transaction(() => {
        ops.forEach((op) => {
          if (op.data === null) sql.exec(DELETE_CHUNK, op.key);
          else sql.exec(UPSERT_CHUNK, op.key, op.data);
        });
      });
    } catch (e) {
      dirty.clear();
      tables = {};
      views = {};
      throw e;
    }
    dirty.clear();
    stats.rowsWritten += ops.length;
    stats.flushes++;
  }

  function loadPriv() {
    if (priv) return priv;
    priv = {};
    const rows = sql.exec(SELECT_PRIV).toArray();
    stats.rowsRead += rows.length;
    rows.forEach((r) => { priv[r.key] = String(r.value); });
    return priv;
  }

  function removeWhere(t, test) {
    const tb = load(t);
    const keep = [];
    let changed = false;
    tb.rows.forEach((r) => {
      if (test(r)) { mark(t, r); changed = true; } else keep.push(r);
    });
    if (changed) tb.rows = keep;
    afterWrite();
  }

  return {
    stats,
    all(t) {
      const tb = load(t);
      if (!views[t]) views[t] = Object.freeze(tb.rows.map(strip));
      return views[t];
    },
    insert(t, row) {
      const tb = load(t);
      const r = clean(row);
      r._q = ++tb.maxQ;
      tb.rows.push(r);
      mark(t, r);
      afterWrite();
      return row;
    },
    insertMany(t, list) {
      const tb = load(t);
      (list || []).forEach((row) => {
        const r = clean(row);
        r._q = ++tb.maxQ;
        tb.rows.push(r);
        mark(t, r);
      });
      afterWrite();
    },
    // Смена даты переносит строку в другой блок: помечаем и старый, и новый
    update(t, id, row) {
      const tb = load(t);
      for (let i = 0; i < tb.rows.length; i++) {
        if (tb.rows[i].id !== id) continue;
        const old = tb.rows[i];
        const r = clean(row);
        r._q = old._q;
        tb.rows[i] = r;
        mark(t, old);
        mark(t, r);
        afterWrite();
        return row;
      }
      return row;
    },
    remove(t, id) { removeWhere(t, (r) => r.id === id); },
    removeMany(t, ids) {
      const set = new Set(ids || []);
      removeWhere(t, (r) => set.has(r.id));
    },
    getPrivate(k) {
      const p = loadPriv();
      return Object.prototype.hasOwnProperty.call(p, k) ? p[k] : null;
    },
    setPrivate(k, v) {
      const p = loadPriv();
      v = String(v);
      if (p[k] === v) return; // то же значение — строку не переписываем
      sql.exec(UPSERT_PRIV, k, v);
      p[k] = v;
      stats.rowsWritten++;
    },
    // Внутри lock изменения копятся и пишутся одной транзакцией в конце (отката нет, как у листов)
    lock(fn) {
      depth++;
      try {
        return fn();
      } finally {
        depth--;
        if (depth === 0) flush();
      }
    },
    flush,
    // Забыть кеш (после deleteAll или для проверки холодного старта)
    reset() { tables = {}; views = {}; priv = null; dirty.clear(); depth = 0; }
  };
}
