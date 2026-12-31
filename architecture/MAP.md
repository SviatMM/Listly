# Voice To-Do Assistant — архітектурна карта

Погоджено дизайн і локальний стек. Нижче запропонована поведінка, файли й сигнатури. У v0.1.0 працюють GET /api/tasks і POST /api/actions для ручного create_todo. На гілці #2 додано complete_todo, delete_todo та POST /api/confirmations. Дані зберігаються в SQLite. Поле mode має зарезервоване значення mock, провайдери ще не підключені. Інші дії й маршрути заплановані. [Explorer](explorer.html) · [План](../PLAN.md) · [Репетиція](../DEFENSE.md).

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

## 02 · Upcoming і Calendar

Upcoming відбирає невидалені open із due_date після локального today. Групувати за датою, всередині дня сортувати за due_time, задачі без часу розміщувати в кінці групи. Недатовані залишаються в Tasks.

Calendar — додаткове локальне подання того самого Snapshot. Відібрати невидалені задачі в межах видимого тижня, застосувати фільтр списку, розмістити за датою та часом. Для дедлайнів без часу використати смугу дня. Окремі таблиці, зовнішній календар і синхронізація не потрібні.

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
 N --> V["Today · Upcoming · Completed · Trash"]
 N -.-> W["Опція · Calendar"]
```

frontend/src/AppShell.tsx тримає snapshot, view, listId, focusId, draft, recording, busy, preview та error. TaskIsland редагує draft. api.ts передає HTTP. selectTasks(snapshot, view, listId, today) → Todo[] фільтрує локально. Tasks показує всі невидалені, зокрема без дати й прострочені. Today ділить сьогоднішні за статусом, Upcoming використовує правила §02. Completed обирає done поза кошиком. Trash обирає тільки deleted_at != null. За потреби додати фільтр списку. Використовувати локальну дату пристрою, оновити її опівночі.

## 04 · FastAPI і контракти

backend/main.py приймає /api. JSON за замовчуванням, без невідомих ключів і неявного приведення типів. Успішна відповідь 200. Нижче повний мінімальний API.

| Метод і шлях | Вхід | Виклик → відповідь |
|---|---|---|
| GET /api/tasks | без тіла | read_snapshot() → Snapshot |
| POST /api/transcribe | multipart audio (непорожній запис), language (мовний тег) | transcribe(audio, language) → {text} |
| POST /api/commands | {text, list_id} | handle_command(text, list_id) → Result |
| POST /api/actions | {list_id, proposal, version?} | handle_selection(list_id, proposal, version) → Result |
| POST /api/confirmations | {token, accept} | resolve_preview(token, accept) → Result |

Snapshot = {mode: "mock" або "live", lists: List[], todos: Todo[]}, включно з Trash. List і Todo містять поля ERD. text — непорожній рядок після trim, list_id — додатне ціле. proposal — Action з §06. version обов’язкова для прямого завершення й видалення, заборонена для створення. Для форми create дозволити на додачу до title необов’язкові description, due_date, due_time за §05. Ці розширення не дозволені моделі. token — непорожній рядок, accept — тільки boolean.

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
 {"kind":"applied","action":"complete_todo","list_id":1,"id":13},
 {"kind":"unchanged","id":13},
 {"kind":"clarify","candidates":[{"id":11,"title":"Звіт за квітень","version":1},{"id":12,"title":"Звіт за травень","version":1}]},
 {"kind":"preview","token":"example","list_id":1,"id":12,"title":"Звіт за травень"},
 {"kind":"cancelled"}
]
```

Помилка {code, message} без сирих даних постачальника. 422 invalid_request для тіла, 404 not_found для відсутньої цілі, 409 conflict для версії чи нечинного token, 502 invalid_provider_response для зламаної відповіді, 429 rate_limit, 504 timeout, 503 unavailable при недоступності, 500 storage_error при помилці БД з rollback. Порожній результат STT → 422 no_speech. За невизначеного наміру clarify з порожнім масивом просить перефразувати.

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

На етапі #2 backend/main.py обробляє ручний вибір у handle_action і підтвердження у resolve_confirmation. Після появи текстових команд заплановано винести оркестрацію у backend/actions.py. backend/providers.py ізолює transcribe та propose. backend/store.py читає й записує. Немає окремих мережевих сервісів для цих функцій.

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

1. transcribe отримує аудіо лише після дозволу. Текст редагується до надсилання. propose(text, candidates) → raw отримує лише запит та id, title невидалених задач вибраного списку. Mock повертає ту саму форму. Імена задач та Instructions є недовіреними даними. Instructions можуть впливати лише на формат назви. Жодних прав на ID, SQL, підтвердження чи зміну правил.
2. parse_action(raw, source) → Action. source задає сервер за маршрутом. Вимагати рівно один об’єкт із дозволеними полями. Відхиляти масиви, невідомі типи, зайві поля, порожню назву, ID або version у вигляді рядка, bool, дробу чи числа ≤ 0.
3. verify_target(action, context, rows) → Checked або clarify чи помилка. context містить список, початкові версії кандидатів та оригінал тексту або явну дію з форми чи рядка. Незалежно розібрати підтримані дієслова й назву після нормалізації пробілів та регістру. Для create перевірити список і зміст назви. При невідповідності запропонувати редаговану форму без запису. Дати й час у складних фразах підтвердити через форму, не вгадувати.
4. Для complete/delete перечитати список. №999, інший список або Trash → 404. «Заверши Купити чай» і №11 замість №13 → clarify. «Заверши звіт» → вибір №11 або №12. Не довіряти самому ID моделі. Запропонувати явний вибір через /api/actions з версією. Змінена під час запиту ціль → 409. Checked містить дозволену дію, список і перевірені дані створення або ID з версією. Зовнішній запит не може передати готовий Checked.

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
 R->>R: selectTasks за датою, списком та статусом
 Note over R,D: Без LLM і змін даних
```

### 7C · Завершення

Ручний сценарій #2 йде від позначки в рядку до POST /api/actions. Клієнт бере list_id, id та version саме з вибраної задачі. Сервер відхиляє помилковий список чи недоступну задачу (404) та застарілу версію (409). Повтор із поточною версією виконаної задачі дає unchanged. Наступна діаграма показує майбутній шлях через модель.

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

make_preview(checked) → preview. Один процес зберігає випадковий одноразовий token у пам’яті на 2 хвилини разом з delete_todo, list_id, id, version. Нове preview замінює попереднє. resolve_preview(token, accept) → Result атомарно забирає token, включно зі скасуванням. Зміна вибору скасовує попередній запит. Після рестарту token нечинний. Заборонити додаткові поля та текстове «так». Для згоди перевірити строк і повторно звірити версію та ціль у транзакції. За конфлікту підтвердження повернути 409. У Trash залишається рядок, відновлення потребує окремого контракту.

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
 D -->|так| E["Відкрити Tasks і виділити рядок"]
 D -->|ні| F["Пояснити розбіжність"]
 C -->|delete| G["Звірити Trash"]
 A -->|preview| H["Назва, ID, згода або скасування"]
 A -->|clarify| I["Явний вибір або новий ввід"]
 A -->|cancelled або unchanged| J["Статус в острівці"]
```

applyResult(result, snapshot) → UIState й за потреби запит читання. Для створеної або виконаної задачі перейти до придатного фільтра. Для видалення звірити deleted_at. Ігнорувати застарілі GET. Повтор показу не виконує POST. Збій читання після COMMIT повідомляти окремо. Без сценаріїв довільного керування DOM чи ОС.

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

1. Після реалізації описати запуск FastAPI з ініціалізацією таблиць, потім React. Звичайний запуск основний, Compose опційно з каталогом даних. Окремий сервер SQLite не потрібний.
2. ACTION_MODE=mock або live. MODEL_API_KEY і STT_API_KEY тільки у backend/.env, ніколи в Git, клієнті, відповідях або логах. Setup пояснює налаштування на сервері. Не передавати аудіо без згоди.
3. Без ключа LLM перевірити Demo, реальні SQL і валідацію. Окремо перевірити реальний STT, ручний ввід без мікрофона, реальну модель, відмову сервісу та збереження після рестарту.
4. Пройти M1–M6, G1, B1–B5 і додаткові перевірки з плану. На захисті за 12 хвилин показати стек, CRUD, одну відмову, код перевірок, стан БД й чесні нотатки. Це заплановані кроки.

[Повні сценарії](../ACCEPTANCE.md) · [Протокол](../templates/QA.template.md) · [Підказки AI_NOTES](../templates/AI_NOTES.template.md)
