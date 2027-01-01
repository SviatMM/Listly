# Voice To-Do Assistant — архітектурна карта

У v0.2.0 прийнято ручні дії й Trash. У v0.3.0 додано текстові команди через детермінований mock, у v0.3.1 — hardening вводу й таймаутів. У v0.4.0 (#4, offline audit) додано серверний конфіг, провайдер-незалежні інтерфейси LLM/STT, адаптер OpenAI REST, `POST /api/transcribe` і диктовку в острівці. У v0.5.0 (#5, прийнято) додано Calendar, 4-вкладкові Settings (server-only ключ, `Permissions`), EN/UK локалізацію, 3 палітри, LLM-first чернетки, одноразові вкладення (`POST /api/commands/attachments`), `+ Add list` (`POST /api/lists`), прямий ручний `trash_todo`/`reopen_todo`/`restore_todo`, `Search`/`Filter`/`More`, тихий UI і модульний рефакторинг. Назви блоків схем позначають операції, точні функції описано в §03–06. [Explorer](explorer.html) · [План](../PLAN.md) · [Репетиція](../DEFENSE.md).

## 01 · Межі системи

```mermaid
flowchart LR
 U["Людина"] --> R["React · Tasks та острівець"]
 R -->|localhost| F["FastAPI"]
 F -->|аудіо| S["STT"]
 S -->|текст| F
 F -->|команда| L["LLM або mock"]
 L -->|пропозиція| G["Схема і ціль на сервері"]
 F -->|форма або кнопка| G
 G -->|дозволено| E["Виконавець"]
 E --> D[("SQLite")]
 D -->|знімок| F
 F -->|текст, Result або Snapshot| R
```

Мінімум роботодавця — створити, побачити, завершити й видалити, справжній STT з ручним вводом, три структуровані дії й незалежна схема. Додатково для першої версії обрано перевірку цілі, підтвердження, Demo, реального провайдера, відмови й перезапуск. Один користувач на localhost без авторизації та деплою. Серверні модулі нижче — функції одного процесу.

## 02 · My List і Calendar

У #3 Today та Upcoming більше не є маршрутами. My List і кожен конкретний список мають один потік. Спочатку відкриті задачі на сьогодні, потім майбутні дати за зростанням. У межах дня сортуємо за due_time, задачі без часу йдуть останніми. Нижче розміщені прострочені, недатовані та виконані з дедлайном на сьогодні. Completed і Trash мають окремий доступ.

У v0.5.0 `Calendar.tsx` викликає `selectWeek(todos, anchor, listId)` для того самого Snapshot. Функція повертає сім днів від понеділка з відкритими задачами обраного списку або всіх списків. Враховуються тільки задачі з датою поза Trash. Час відображається без зсуву часового поясу. Для задач без часу є All day. Окремих таблиць і синхронізації немає.

## 03 · React і стан

```mermaid
flowchart LR
 A["AppShell"] --> N["Tasks · фільтри"]
 A --> I["TaskIsland · текст і мікрофон"]
 A --> B["TaskForm або TodoRow"]
 I --> H["api.ts"]
 B --> H
 H -->|Result| P["applyResult"]
 P -->|preview| C["Діалог видалення"]
 C -->|вибір| H
 P -->|оновити| Q["GET /api/tasks"]
 Q -->|Snapshot| N
 N --> V["My List · Completed · Trash"]
 N -.-> W["Calendar · #5"]
```

У `frontend/src/AppShell.tsx` зберігаються snapshot, view, чернетки команди й форми, choices, pendingDelete, локальні вподобання та статус, а життєвий цикл мікрофона (`idle` / `requesting` / `recording` / `transcribing`, `MediaRecorder`, `AbortController`, тихе скасування) винесено в `frontend/src/useVoiceDictation.ts` із помічниками у `frontend/src/voice.ts`. `TaskIsland` (`island.css`) передає текст і файли в `runCommand(choice?)`, а `TaskWorkspace.tsx` рендерить заголовок і список задач. Транскрипт із `/api/transcribe` лише дописується в чернетку (`appendTranscript`) для явного Send (із фіксацією списку й скасуванням при навігації). `api.ts` виконує HTTP з повним deadline і зовнішнім `AbortSignal` для Cancel. Якщо обрано конкретний список, команда стосується його, інакше використовується типовий список, за замовчуванням Inbox. `taskViews.ts` обчислює подання через `selectTaskStream`, `selectUpcomingGroups`, `selectWeek` та `viewIncludesTask`. `TaskRow` зберігає лише стан меню. `DateTimeControls.tsx` (`pickers.css`) інкапсулює пікери списку, дати й часу. Ручне завершення і текстова команда використовують `showCompletion`, а видалення — один `DeleteConfirmDialog`.

У #5 `TaskNavigation` перемикає Tasks, Calendar і чотири категорії `Settings`. `preferences.ts` зберігає в браузері п’ять вподобань: тему (`System`/`Light`/`Dark`), палітру (`novastory`/`paper`/`sage`), мову інтерфейсу (`en`/`uk`), формат часу 12/24 h та ID типового списку. Режим, ключ, моделі, інструкції й мова STT належать серверу. Після завершення `showCompletion` оголошує підтверджений результат через прихований статус без переходу.

## 04 · FastAPI і контракти

`backend/main.py` читає `backend/.env` (або `TODO_ENV_PATH`) і змінні оточення через `backend/config.py` (`Settings.from_env` + `RuntimeSettings`) та створює app. `backend/app.py` містить `create_app(path, propose_fn, settings, transcriber, env_file)`, lifespan, маршрути `/api`, перевірку локального `Origin`/`Sec-Fetch-Site` на `/api/settings`, `/api/commands`, `/api/commands/attachments`, `/api/transcribe`, `/api/actions` і `/api/confirmations`, і JSON-обробники помилок. `backend/providers.py` визначає протоколи `CommandProvider` і `Transcriber` та мінімальний REST-адаптер OpenAI (`httpx2`, `verify=True`, `follow_redirects=False`, без ретраїв). `backend/audio.py` потоково читає multipart у пам’яті (ліміт 5 МБ, без запису на диск) і перевіряє MIME, magic bytes та тишу PCM WAV. `backend/attachments.py` валідує до 3 одноразових файлів по 5 MiB (зображення, PDF, обмежено розпакований DOCX, MD/JSON/TXT) без запису на диск і без доступу до виконавця дій. `backend/demo_schedule.py` ізолює офлайн-парсер сьогодні/завтра й явного часу для Demo. JSON за замовчуванням, без невідомих ключів і неявного приведення типів. Успішна відповідь 200. Нижче повний мінімальний API.

| Метод і шлях | Вхід | Виклик → відповідь |
|---|---|---|
| GET /api/tasks | без тіла | `read_snapshot(path, mode)` → Snapshot |
| POST /api/lists | `{name}` (до 80 символів, 1 рядок, `Origin`/`Sec-Fetch-Site` check) | `store.create_list(path, name)` → `{id, name}` або `409 conflict` на дублікат |
| GET /api/settings | без тіла (`Origin`/`Sec-Fetch-Site` check) | `RuntimeSettings.public_status()` → безпечні статуси (`Cache-Control: no-store`, без ключа) |
| PUT /api/settings | `{action_mode?, ai_permissions?, api_key?, clear_api_key?, model_name?, stt_model?, speech_language?, instructions?}` | `RuntimeSettings.update(...)` → атомарний `backend/.env` (`0600`) → безпечні статуси (`no-store`) |
| POST /api/transcribe | multipart `audio` (до 5 МБ, magic bytes), опційно `language` (`uk`/`en`) | `read_bounded_audio_request` → `Transcriber.transcribe` → `{text}` |
| POST /api/commands | `{text, list_id, local_date?, clarify_context?}` | `handle_command(body, actions, provider, mode, instructions, permissions)` → Result |
| POST /api/commands/attachments | `{list_id, text?, local_date?, clarify_context?, files[1..3]}` (Live-only, `no-store`) | `attachments.suggest_task(...)` → review-only `draft` або `clarify` |
| POST /api/actions | `{list_id, proposal, version?}` (`create/complete/delete` + ручні `reopen/restore/trash_todo`) | `Actions.execute(body)` → Result |
| POST /api/confirmations | `{token, accept}` | `Actions.confirm(body)` → Result |

Snapshot = {mode: "mock" або "live", lists: List[], todos: Todo[]}, включно з Trash. List і Todo містять поля ERD. text — від 1 до 500 символів після trim, list_id — додатне ціле. proposal — Action з §06. version обов’язкова для прямого завершення й видалення, заборонена для створення. Для форми create дозволити на додачу до title необов’язкові description, due_date, due_time за §05. Ці розширення не дозволені моделі. token — непорожній рядок, accept — тільки boolean.

Приклади запитів для острівця, кнопки та підтвердження відповідно. Для команд у загальному поданні явно показати поточний список, початково Inbox. Для кнопки передавати список самого рядка.

```json
[
 {"text":"Заверши Купити чай","list_id":1},
 {"list_id":1,"proposal":{"action":"delete_todo","id":12},"version":1},
 {"token":"example","accept":true}
]
```

Result розрізняє поле kind. Нижче наведені всі форми, значення для прикладу.

```json
[
 {"kind":"draft","list_id":1,"title":"Піти в зал","due_date":"2027-01-02","due_time":"10:00"},
 {"kind":"applied","action":"complete_todo","list_id":1,"id":13},
 {"kind":"unchanged","id":13},
 {"kind":"clarify","action":"complete_todo","candidates":[{"id":11,"title":"Звіт за квітень","version":1},{"id":12,"title":"Звіт за травень","version":1}]},
 {"kind":"preview","token":"example","list_id":1,"id":12,"title":"Звіт за травень"},
 {"kind":"cancelled"}
]
```

Помилка {code, message} без сирих даних постачальника. 422 invalid_request / invalid_attachment для тіла чи файлів, 413 payload_too_large для перевищення ліміту байтів, 404 not_found для відсутньої цілі, 409 conflict для версії чи нечинного token, 502 invalid_provider_response для зламаної відповіді, 429 rate_limit, 504 timeout, 503 unavailable при недоступності, 500 storage_error при помилці БД з rollback. Порожній результат STT → 422 no_speech. За невизначеного наміру clarify з порожнім масивом повертає стисле уточнення (або просить перефразувати). Для непорожнього списку кандидатів додано action, щоб клієнт показав потрібну дію без повторного розбору тексту. Коди 429, 503, 504 і no_speech реалізовано в `providers.py` та `audio.py` (перевірено offline на `MockTransport`).

```mermaid
flowchart LR
 H["handle_command"] --> P["propose"]
 P --> S["parse_action"]
 B["handle_selection"] --> S
 S --> V["verify_target"]
 V -->|create або complete| X["execute"]
 V -->|delete| W["make_preview"]
 W -->|окремий POST| K["resolve_preview"]
 K -->|згода і звірка| X
 X --> D["SQL і COMMIT"]
```

`backend/commands.py` готує перевірений CreateRequest або SelectionRequest. `backend/actions.py` містить спільний Actions.execute та Actions.confirm. Один екземпляр Actions на застосунок тримає одне підтвердження й блокування. `backend/store.py` відповідає за SQL і транзакції.

## 05 · SQLite

```mermaid
erDiagram
 lists ||--o{ todos : contains
 lists {
   INTEGER id PK
   TEXT name
 }
 todos {
   INTEGER id PK
   INTEGER list_id FK
   TEXT title
   TEXT description
   TEXT status
   TEXT due_date
   TEXT due_time
   TEXT deleted_at
   INTEGER version
 }
```

Один data/todos.sqlite3. Увімкнути foreign_keys для кожного з’єднання. lists.id і todos.id призначає БД. Початковий Inbox створити один раз. Поля обов’язкові, крім чотирьох nullable — description (текст), due_date (дійсна YYYY-MM-DD), due_time (локальний HH:MM тільки з датою), deleted_at (UTC ISO 8601). name та title непорожні, дублікати назв дозволені. list_id посилається на lists.id. CHECK для status у open / done і version ≥ 1. Новий запис open, version 1, deleted_at NULL.

execute(checked) → Result. Параметризований SQL, жодного складання запиту з тексту. При UPDATE умова id = ? AND list_id = ? AND version = ? AND deleted_at IS NULL. Для завершення додати status = 'open'. Змінити статус або deleted_at та збільшити version в одній транзакції. Один змінений рядок і COMMIT дають applied. Нуль — перечитати й відрізнити відсутність, конфлікт та вже виконану задачу. Повтор завершення зі свіжою версією дає unchanged. Застаріла версія дає 409. Не тримати транзакцію під час виклику провайдера.

## 06 · Від голосу до дозволу на запис

```mermaid
flowchart LR
 M["Мікрофон"] -->|запис| S["STT"]
 M -->|відмова| T["Поле острівця"]
 S -->|текст або повтор| T
 T -->|надіслати| L["LLM або mock"]
 L --> G{"Строга схема?"}
 G -->|ні| X["Без запису"]
 G -->|так| A{"Намір і ціль?"}
 A -->|невідомий ID| X
 A -->|кілька або інша| Q["Уточнити"]
 A -->|точний збіг| D["Виконати або preview"]
```

| Дія | Приклад виходу моделі |
|---|---|
| Створити | `{"action":"create_todo","title":"Купити чай"}` |
| Завершити | `{"action":"complete_todo","id":13}` |
| Видалити | `{"action":"delete_todo","id":12}` |

1. **Канал створення (`draft` або автостворення за `AI_PERMISSIONS`):** у `live`-режимі природні фрази створення (`propose_draft`) та файли (`suggest_from_files`) використовують `DRAFT_JSON_SCHEMA` (фізично без `id` і без `complete_todo`/`delete_todo`) і не отримують наявні задачі. Сервер перевіряє пропозицію через `validate_task_draft` (однорядковий заголовок, календарні межі, безпечне питання уточнення ≤ 160 символів). У `Limited` (за замовчуванням) повертається `kind: "draft"` у форму; у `Standard` та `Full` однозначне текстове/голосове створення виконується автоматично, а файли завжди залишаються чернеткою. У `mock`-режимі діє та сама політика дозволів.
2. **Канал завершення/видалення (`complete_todo` / `delete_todo`):** `command_candidates(path, list_id)` читає ID, назви й версії невидалених задач поточного списку. У `live`-режимі `OpenAICommandProvider.propose` отримує лише обмежений список `[{id, title}]` (до 100 задач / 12 000 символів, без версій, описів, дат, інших списків і Trash) та пропонує JSON за `PROPOSAL_JSON_SCHEMA`.
3. `PROPOSAL.validate_python(raw, strict=True)` незалежно допускає лише `CreateProposal` або `TaskSelection` (`reopen_todo`, `restore_todo` і прямий ручний `trash_todo` доступні тільки з ручного UI через `/api/actions`). Заборонено масиви, зайві поля, нечислові та недодатні ID. Помилка пропозиції дає `502`, помилка вхідного `CommandRequest` — `422`. До виклику провайдера `handle_command` блокує багаторядкові, складені, заперечені/виключні (`не чай`, `except #1`), масові (`видали всі`, `очисти список`, `delete all`) та спроби змінити дозволи/налаштування (`set permissions`, `увімкни повний доступ`).
4. Для `complete`/`delete` сервер перечитує кандидатів. Невідомий ID, чужий список або Trash дають `404`. Зміна набору чи версій під час запиту дає `409`. Потрібен єдиний точний збіг назви в дозволених обгортках або явне `#13`/`№13`. Інший наявний ID, частковий збіг або дублікати повертають `clarify` з `{id, title, version}`. У `Limited` і завершення, і видалення йдуть через одноразовий 120-секундний `preview` (`action`: `complete_todo` або `delete_todo`) + `/api/confirmations`; у `Standard` однозначне завершення застосовується одразу, а видалення потребує підтвердження; у `Full` однозначне одиничне переміщення у Trash виконується без підтвердження з можливістю відновлення (`restore_todo`, без hard delete).

## 07 · Чотири операції й відновлення

### 7A · Створення

```mermaid
sequenceDiagram
 participant R as Острівець
 participant F as FastAPI
 participant L as LLM або mock
 participant D as SQLite
 R->>F: POST /api/commands · Додай купити чай
 F->>L: propose з кандидатами Inbox
 L-->>F: create_todo без ID
 F->>F: Схема, намір, назва і список
 F->>D: INSERT open у транзакції
 D-->>F: COMMIT і новий ID 13
 F-->>R: applied, list_id 1, id 13
 R->>F: GET /api/tasks
```

### 7B · Перегляд

```mermaid
sequenceDiagram
 participant R as Tasks
 participant F as FastAPI
 participant D as SQLite
 R->>F: GET /api/tasks
 F->>D: read_snapshot
 D-->>F: lists і todos, включно з Trash
 F-->>R: Snapshot з mode
 R->>R: selectTaskStream за датою, списком та статусом
 Note over R,D: Без LLM і змін даних
```

### 7C · Завершення

Ручний сценарій #2 йде від позначки в рядку до POST /api/actions. Клієнт бере list_id, id та version саме з вибраної задачі. Сервер відхиляє помилковий список чи недоступну задачу (404) та застарілу версію (409). Повтор із поточною версією виконаної задачі дає unchanged. Наступна діаграма показує шлях через mock.

```mermaid
sequenceDiagram
 participant R as Острівець
 participant F as FastAPI
 participant L as LLM або mock
 participant D as SQLite
 R->>F: Заверши Купити чай
 F->>L: текст і кандидати
 L-->>F: complete_todo та ID
 F->>D: перечитати список
 D-->>F: назви, статуси, версії
 alt Невідома або неправильна ціль
 F-->>R: 404 або clarify без змін
 else №13 збігається
 F->>D: UPDATE лише open за ID, списком і версією
 D-->>F: 1 зміна або 0
 F-->>R: applied, unchanged або конфлікт
 end
```

### 7D · Видалення з підтвердженням

```mermaid
sequenceDiagram
 participant R as Tasks
 participant F as FastAPI
 participant D as SQLite
 R->>F: POST /api/actions · delete_todo, №12, v1, Inbox
 F->>D: звірити №12 і версію після перевірки схеми
 D-->>F: Inbox, №12, v1
 F-->>R: preview з назвою і token
 R->>F: POST /api/confirmations · token, accept
 alt Скасовано або token нечинний
 F-->>R: cancelled або 409 без змін
 else Згода і чинний token
 F->>D: UPDATE deleted_at лише для Inbox, №12, v1
 D-->>F: 1 рядок після COMMIT або 0
 F-->>R: applied або конфлікт
 end
```

Actions.execute для delete_todo повертає preview (у Limited — також для complete_todo). Один процес зберігає випадковий одноразовий token у пам’яті на 2 хвилини разом з дією, list_id, id, version. Нове preview замінює попереднє. Actions.confirm(body) → Result атомарно забирає token, включно зі скасуванням. Зміна вибору скасовує попередній запит. Після рестарту token нечинний. Заборонити додаткові поля та текстове «так». Для згоди перевірити строк і повторно звірити версію та ціль у транзакції. За конфлікту підтвердження повернути 409. У Trash залишається рядок, який можна повернути через `restore_todo` (кнопка Restore / Відновити).

### 7E · Збій і повтор

```mermaid
sequenceDiagram
 participant R as Острівець
 participant F as FastAPI
 participant P as Провайдер
 R->>F: команда
 F->>P: propose
 alt 429 або timeout до запису
 F-->>R: Зберегти текст, пояснити збій
 Note over R,F: Повтор тільки вручну
 else Втрачена відповідь після можливої зміни
 R->>F: GET /api/tasks
 F-->>R: Звірити Snapshot
 Note over R,F: Не повторювати POST автоматично
 end
```

Дублікати назв можуть завадити однозначній перевірці. Показати невизначеність. Не обіцяти захисту від повторного створення після ручного повтору.

## 08 · Видимий результат

```mermaid
flowchart LR
 A["applyResult"] -->|applied| C["GET /api/tasks"]
 C -->|create або complete| D{"Точний ID і список?"}
 D -->|так| E["Підтвердити результат"]
 D -->|ні| F["Пояснити розбіжність"]
 C -->|delete| G["Звірити Trash"]
 A -->|preview| H["Назва, ID, згода або скасування"]
 A -->|clarify| I["Явний вибір або новий ввід"]
 A -->|cancelled або unchanged| J["Оголосити стан"]
```

runCommand і ручні обробники викликають refresh(expected). Усі успішні дії та скасування (створення, завершення, повторне відкриття, переміщення в Trash, відновлення) оновлюють UI тихо без видимих status-банерів і оголошують результат читачу екрана через `.sr-only`; видимими лишаються лише реальні помилки, уточнення та підтвердження. Перехід до Trash виконується через навігацію. Для видалення звірити deleted_at. Ігнорувати застарілі GET. Повтор показу не виконує POST. Збій читання після COMMIT повідомляти окремо. Без сценаріїв довільного керування DOM чи ОС.

## 09 · Запуск, перевірки та захист

```mermaid
flowchart LR
 R["React dev server"] -->|проксі /api| F["FastAPI · loopback"]
 E["backend/.env"] --> F
 F --> D[("data/todos.sqlite3")]
 F -->|mock| M["Demo · локальний propose"]
 F -->|live| P["Реальний LLM"]
 F -->|окремо| S["STT"]
```

1. Запуск FastAPI (`backend/requirements.txt`), тестів (`backend/requirements-dev.txt`) та React описано у [README](../README.md). Звичайний запуск основний, Compose опційно з каталогом даних. Окремий сервер SQLite не потрібний.
2. За замовчуванням (`ACTION_MODE=mock`) працює локальний Demo без ключів, а `/api/transcribe` повертає `503 stt_unavailable` без зовнішніх викликів. `ACTION_MODE=live` вмикається явно через `backend/.env` (`MODEL_API_KEY`, `MODEL_NAME`, `STT_MODEL`, опційно `STT_API_KEY`). Ключі ніколи не потрапляють у Git, клієнт, відповіді або логи. Аудіо надсилається лише після явного натискання Dictate/Stop, транскрипт не відправляється без явного Send.
3. Без ключа LLM перевірити Demo, реальні SQL і валідацію. Окремо перевірити реальний STT, ручний ввід без мікрофона, реальну модель, відмову сервісу та збереження після рестарту.
4. Пройти M1–M6, G1, B1–B5 і додаткові перевірки з плану. На захисті за 12 хвилин показати стек, CRUD, одну відмову, код перевірок, стан БД й чесні нотатки. Це заплановані кроки.

[Повні сценарії](../ACCEPTANCE.md) · [Протокол](../templates/QA.template.md) · [Підказки AI_NOTES](../templates/AI_NOTES.template.md)
