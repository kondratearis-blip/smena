# План: таблица сотрудников «Смена»

**Спека**: `spec.md` | **Дата**: 2026-11-13

## Стек
- Статичный сайт: `index.html`, `css/app.css`, классические скрипты без сборки (`js/core.js` — ядро, `js/api.js`, `js/ui.js`, `js/start.js`, `js/worker.js`, `js/admin.js`).
- Сервер: Google Apps Script (веб-приложение «от имени владельца, доступ — все»), привязанный к Google-таблице. `apps-script/Code.gs` = `js/core.js` + `apps-script/sheets-adapter.js`, склеивает `node scripts/build-gas.mjs`.
- Анимации: GSAP 3.15 + motion-kit (локально, `js/vendor/gsap`). QR: qrcode-generator 1.4.4 (cdnjs).
- Шрифт Onest (Google Fonts, кириллица).
- Тесты ядра: `node scripts/test-core.mjs` (без зависимостей).

## Архитектура
```
браузер ── api.js ──┬─ демо: SmenaCore + LocalStore (localStorage)
                    └─ Google: fetch POST text/plain → Apps Script doPost → SmenaCore + SheetStore (листы)
```
Один протокол: `{action, token, ...}` → `{ok:true, data}` | `{ok:false, error, code}`. `text/plain` — чтобы не было CORS-preflight (Apps Script его не умеет); редирект на googleusercontent fetch проходит сам.

### Хранилище (интерфейс store, синхронный)
`all(table)`, `insert(table,row)`, `update(table,id,row)`, `remove(table,id)`, `getPrivate(key)`, `setPrivate(key,val)`, `lock(fn)`.
- SheetStore: лист на таблицу, строка 1 — русские заголовки, формат ячеек «текст», колонки по порядку схемы; кэш на запрос; запись под `LockService`. Приватное — `PropertiesService` (пароль, секрет, счётчик ошибок).
- LocalStore: таблицы в `localStorage['smena-demo-v1']`.

### Схема
| Таблица (лист) | Колонки |
|---|---|
| staff «Сотрудники» | id, name, position, phone, payType (hour/shift/month), rate, color, active, pinHash, pinVersion, note, createdAt |
| shifts «График» | id, staffId, date, start, end, breakMin, note |
| entries «Табель» | id, staffId, date, inAt, outAt, source (worker/admin), inGeo, outGeo, note, edited |
| adjustments «Начисления» | id, staffId, date, type (bonus/fine/advance/payout), amount, note, createdAt |
| settings «Настройки» | id (ключ), value |

Время отметок — ISO UTC; даты и часы графика — местные строки `YYYY-MM-DD`, `HH:MM`; смещение пояса — настройка `tzOffset` (мин, по умолчанию 360 — Бишкек).

### Действия API
- Без входа: `info`, `login {pin}`, `adminLogin {password}`.
- Работник: `me`, `clockIn {geo}`, `clockOut {geo}`, `myMonth {month}`.
- Администратор: `bootstrap {from,to}`, `saveStaff`, `archiveStaff`, `resetPin`, `saveShift`, `deleteShift`, `paintShift`, `copyWeek {from,to}`, `saveEntry`, `deleteEntry`, `saveAdjustment`, `deleteAdjustment`, `payroll {from,to}`, `payOut`, `saveSettings`, `changePassword`, `exportSheet` (только Google).

### Расчёт (ядро)
- Часы отметки = (уход − приход), округление до N минут (к ближайшему); незакрытые не считаются.
- Источник часов: `actual` / `plan` / `mixed` (прошедший день без отметки → по графику, за вычетом перерыва).
- Опоздание: приход − (начало смены + льгота), если в этот день есть смена.
- Начислено: час — ставка × часы; смена — ставка × дни с работой; оклад — Σ по дням периода (оклад / дней в месяце) × min(1, отработано смен / смен по графику) (графика нет → 1).
- К выплате = начислено + премии − штрафы − авансы − выплаты.

### Токены
`base64url(JSON{r,s,v,e}).HMAC-SHA256(secret)`; `v` — версия кода сотрудника или пароля администратора. Секрет создаётся при `setup`.

## План движения (GSAP)
- Старт: вступительный каскад (заголовок по строкам, карточка входа), фон — сетка графика, которая сама «закрашивается» волной; клавиатура кода — нажатия, тряска при ошибке, точки кода.
- Ниже — продающая часть: главная сцена `data-stack` «три шага» (кисть графика → отметка с телефона → ведомость), счётчики, бегущая строка видов бизнеса.
- Рабочие экраны: смена вкладок, каскад строк при первой загрузке, счётчики сумм, кнопка смены с кольцом и пульсом, «поп» клетки при закраске кистью.
- Без ScrollSmoother: в таблицах нужен `position: sticky`.
- «Уменьшить движение» — всё статично.

## Проверка
- `node scripts/test-core.mjs` — расчёты, входы, отметки, геозона, токены.
- Встроенный браузер: демо-вход работником и администратором, 375 и 1440, консоль.
- `check-motion.mjs` на 1440 / 375 / reduce.
