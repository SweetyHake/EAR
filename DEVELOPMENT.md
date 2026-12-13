# EAR Module — Development History & Bug Log

## Session 1: Per-playlist volume + architecture refactoring

### Volume system: global → per-playlist
- `localVolume` (одна переменная) → `playlistVolumes[playlistId]`
- Тип настройки: `Number` → `Object {playlistId: volume}`
- Миграция старых данных: если настройка была `Number`, при чтении размазывается на все существующие плейлисты

### Архитектурные изменения
- `common.mjs` — общие константы, log с уровнями, DOM-селекторы, общие утилиты
- `music-player.mjs` — классы `EarState` и `EarPlayerWidget`, тонкий `handleDirectory`
- `name-hiding.mjs` — один MutationObserver, без каскадов setTimeout

### Починено
- CSS `.sound-controls` — `flex: 0 0 32px` от Foundry (кнопки не влезали)
- StopEvent блокировал фокус — `btn.blur()` добавлен
- `_startLiveUpdate` не вызывался для новых виджетов — перенесён в конструктор
- `_startLiveUpdate` дублировался в `mount()` — удалён из mount
- Первый tick завершался без `setTimeout` — добавлен `setTimeout(tick, 250)` при ранних return
- Ленивый destroy использовал stale `activeIds` — заменён на `document.querySelector`
- Double-fade в `fadeGain` — добавлены `_fadeTimers`

---

## Session 2: Fade, crossfade, preview, normalization

### Добавлено
- **Fade in/out** — `gainNode.linearRampToValueAtTime`, настройки `fadeDuration`
- **Crossfade** — одновременный ramp out/in при next/prev
- **Preview** — `HTMLAudioElement` для локального предпрослушивания
- **Normalization** — fetch → `OfflineAudioContext.decodeAudioData` → peak → gain multiplier
- **Track interval** — пауза между треками

### Починено
- Preview не учитывал `ps.volume` (собственная громкость звука) — добавлен во все 6 мест
- Preview не учитывал глобальные каналы (`globalPlaylistVolume` и т.д.) — добавлен `_getGlobalChannelVolume`
- Interval: Foundry асинхронно перезаписывал gainNode после хука — добавлены отложенные `setTimeout(applyLocalVolume, [50, 150, 400])`
- Interval: `fadingSounds` не устанавливался — liveUpdate обнулял тишину
- Fade-out: `onComplete` убивал свежезапущенный звук — `if (ps.playing) return;`
- Локализация заменена на Foundry-ключи (`PLAYLIST.SoundPlay`, `PLAYLIST.ModeSequential` и т.д.)

---

## Session 3: Код-ревью — критические баги

| Баг | Причина | Фикс |
|---|---|---|
| Утечка в `fadingSounds` | `crossfade` вручную добавлял id, а `fadeGain` в early-return ветках не удалял → id навсегда блокировал контроль громкости | `fadeGain` — единственный владелец add/delete; чистка во всех exit-путях (common.mjs) |
| Пустая строка при close с fade | Виджет уничтожался сразу, звук ещё «играл» (fade), нативные контролы скрыты | Отложенный teardown до завершения fade + `_teardown()` |
| Манки-патч `render` возвращал `this` | `ApplicationV2#render` — async, возвращает Promise | `return Promise.resolve(this)` |

---

## Session 4: Ревью — оставшиеся проблемы

- **Пустые строки для streaming/незагруженных треков** — нативные контролы скрывались до проверок `streaming`/`dur <= 0`; теперь скрываются только когда виджет есть или будет
- **Name-hiding observer** — `m.target.closest?.()` на текстовых нодах не работает → срабатывал на каждый тик виджета; фикс: `parentElement`
- **`AUDIO_CACHE` держал до 40 МБ/файл** — кэшируется пик (число), не семплы
- **`getNormalizationGain` читал настройку каждый тик** — кэш + `invalidateNormGains()` (onChange)
- **Двойной скан при рендере** — `renderPlaylistDirectory` + `renderSidebarTab` дублировались (parentClassHooks=true); убран `renderSidebarTab`
- **`ps.synchronize()` — мёртвый код** (в v14 метода нет) — удалён
- **Unbounded normalization gain** (425 для тихого трека) — `MAX_NORM_GAIN = 4`
- **Тултип repeat всегда одинаковый** — `EAR.RepeatOn/Off`
- **`setLogLevel` не использовался** — настройка «Log level» (позже убрана из UI)

---

## Session 5: Два блока на трек (регрессия)

| Баг | Причина | Фикс |
|---|---|---|
| Двойной виджет на трек | Проверка `S.controls.get` стояла ДО `await ps.load()`; два конкурентных `handleDirectory` (хук + дебаунс) оба проходили проверку и оба создавали виджет | Проверка существующего виджета ПОСЛЕ `await` — создание атомарно |

---

## Session 6: Только EAR — без вспышек нативного UI

`handleDirectory` переписан на три прохода:
1. **Pass 1 (синхронно)** — скрыть нативные контролы всех не-streaming звуков (нет вспышки во время загрузки)
2. **Pass 2 (синхронно)** — создать/перемонтировать виджеты сразу (длительность 0, live-цикл заполнит) — без пустых строк
3. **Pass 3** — `await ps.load()` (идемпотентно)

Streaming-треки оставляют нативный UI (не бывает пустых строк). Гонка из Session 5 не вернулась: pass 2 полностью синхронный.

---

## Session 7: Убраны задержки взаимодействия

- Interaction lock: после volume-драга 100 → **30мс**, после seek 400 → **120мс**
- Seek: объединён `{playing:false, pausedTime}` в один апдейт (2 round-trip вместо 3)
- Дебаунс `refreshDirectory`: 80 → **16мс**
- Live-цикл: 250 → **150мс**
- Колесо: троттл 600 → **250мс**, `wheelActive` 150 → **50мс**
- Оптимистичный отклик кнопок play/mode/repeat (live-цикл корректирует при сбое)
- `injectPreviewControls`: 50 → 16мс

---

## Session 8: Задержка при остановке

Close-кнопка: строка скрывается **мгновенно** (`display:none`), аудио затухает в фоне, после fade звук останавливается и Foundry удаляет скрытую строку.

---

## Session 9: Освежение настроек

В UI осталось 5 ключевых параметров: Volume slider controls, Smooth start and stop, Crossfade between tracks, Silence between tracks, Hide track names from players.
`fadeDuration`/`crossfadeDuration` — скрыты (config:false, значения сохраняются), `logLevel` — удалён.

---

## Session 10: Перевод

en/ru обновлены: человечнее, короче; подсказки без точек в конце; «Предпрослушивание» для preview.

---

## Session 11: Настройка скрытия названий

`hideTrackNames` (toggle, по умолчанию вкл): `shouldHideName` проверяет настройку (кэш); при выключении названия **восстанавливаются** (leaf-узлы помечаются `data-ear-hidden`).

---

## Session 12: Цель слайдера громкости

> **Устарело (Session 15):** настройка `volumeTarget` удалена. См. Session 15.

`volumeTarget` (select): только трек (`ps.volume`, через `debounceVolume`) / весь плейлист (как раньше) / вся музыка (`core.globalPlaylistVolume`, синк через хук `globalPlaylistVolumeChanged`).
Заодно: `_buildDOM` применяет полную эффективную громкость (`playlist × track × norm`).

---

## Session 15: Разделение громкости плейлиста и трека (issue: per-track volume)

Модель: `effective = core global × playlist (EAR) × track (ps.volume) × normalization`. Каждая ступень хранится и регулируется независимо.

- **VolumeController** (`VC`) — единственный владелец семантики громкости: `setTrackVolume(Live)`, `setPlaylistVolume(Live)`, `toggleTrackMute`, `togglePlaylistMute`. Убрана мультиплексация одного слайдера между целями.
- **Слайдер в строке трека** теперь всегда показывает и меняет только `ps.volume`.
- **Заголовки групп**: `syncGroupHeaders` вставляет перед первым играющим треком каждого плейлиста бар `.ear-pl-header` (имя + слайдер + мьют), управляющий ступенью playlist; рефы в `S.plHeaders`, пересоздание при потере `isConnected`.
- Alt = быстрое управление соседней ступенью (Alt на треке → плейлист, Alt на заголовке → вся музыка).
- Настройка `volumeTarget`, хук `globalPlaylistVolumeChanged`, методы `syncVolumeUI/syncGlobalVolumeUI` удалены.

---

## Session 13: Пауза между треками не работала

| Баг | Причина | Фикс |
|---|---|---|
| Интервал не срабатывал в shuffle / при wrap-around | Флаг `trackEnded` ставился хуком завершившегося трека, а хуки идут в порядке коллекции — `playing:true` следующего мог прийти раньше | Решение отложено на макротаск (`setTimeout(0)`) — оба хука успевают отработать |
| Тишина не держалась при медленной загрузке | Разовые таймеры [50,150,400]мс | `S.intervalWait` + удержание 0.0001 live-циклом каждый тик |

---

## Session 14: Финальная тщательная проверка

| Баг | Причина | Фикс |
|---|---|---|
| **Crossfade не работал на v14** | `if (typeof pl.playNext === "function")` — в v14 метод существует, fallback с кроссфейдом никогда не выполнялся | Убран short-circuit; next/prev всегда идут через логику EAR (`playbackOrder` + crossfade) |
| Ложная пауза после ручного next/prev | `_userStopped[cur.id]` не ставился в playNext-пути → остановка трека выглядела естественным концом | Флаг ставится всегда, в т.ч. в crossfade-ветке |
| Шторм `globalPlaylistVolumeChanged` | Каждый input-event драга дёргал синк всех виджетов | Дебаунс 50мс |
| Полный скан name-hiding на каждый хук | `updatePlaylistSound`/`updatePlaylist`/`globalPlaylistVolumeChanged` без дебаунса | `scheduleHideNames()` 60мс |
| Observer предпросмотра без дебаунса | Полный скан на каждую DOM-мутацию | Дебаунс 50мс |
| Перезапуск трека во время close-fade убивал его | Колбэк фейда не отличал «не останавливался» от «перезапущен» | Маркер `S.closing`: play-обработчик снимает его и отменяет фейд (`cancelGainRamps`) |
| Health-check GM (30с) ломал тишину интервала | Выставлял полную громкость, игнорируя `intervalWait` | Health-check уважает `intervalWait` |

---

## Session 15: Мерцание при закрытии двух треков

| Баг | Причина | Фикс |
|---|---|---|
| Строки «багаются и мерцают» при закрытии двух треков | Завершение fade первого трека → ре-рендер Foundry → строка второго (ещё затухающего) пересоздавалась видимой (inline `display:none` терялся) | `S.closing` (Set): pass 1 `handleDirectory` прячет строку заново на каждом запуске; маркер чистится в fade-cb, stop-ветке хука и по выходу из `.currently-playing` |

## Session 16: Локальная громкость трека

ps.volume — серверное поле документа, пишется всем клиентам. Слайдер трека теперь пишет ТОЛЬКО локальный слой: S.trackVolumes (клиентская настройка trackVolumes, дебаунс 400 мс). Эффективная громкость = global × playlist (EAR) × track (локальный) × norm. Все ps.volume/sound.volume в music-player заменены на S.getTrackVolume(id); debounceVolume и ветка changes.volume в updatePlaylistSound удалены. radio-engine не тронут (там серверная громкость осознанна).

---

## Session 17: Вспышка полной громкости при старте трека

| Проблема | Причина | Фикс |
|---|---|---|
| Трек первые доли секунды играет громче, чем должен | Ядро стартует звук на своей громкости (`PlaylistSound#sync` → `sound.load({autoplay})` → громкость = сырой документный `ps.volume`; её слои EAR — playlist × track × norm — добавлялись позже: хук `updatePlaylistSound` стрелял до начала звука (gainNode ещё нет → все чекпойнты 0/50/250 мс вхолостую), живой тик догонял только через ≤150 мс после фактического старта | Патч двух воронок ядра вместо гонки «после факта»: `_createSound` метит Sound владельцем-PlaylistSound (WeakMap); `Sound#play` переписывает `options.volume` ДО сборки пайплайна (#queuePlay ставит gain из него же → первые сэмплы уже правильные, родной fade-in едет к нашему значению); `Sound#fade` переписывает ненулевые цели (`_onStart` пере-фейдит к сырому ps.volume сразу после play(), `sync()` пере-фейдивает играющие звуки на каждом обновлении документа). Нулевые цели не трогаем — это фейд-ауты stop/естественного конца |
| Бонус | Заодно закрыт «провал» громкости на каждом обновлении играющего трека: раньше `sync()` уводил ramp к ps.volume, пока reassert-чекпойнты не возвращали | Теперь обе стороны считают одно значение |

Разметка звуков только для PlaylistSound-документов — радио (AmbientSounds), предпрослушивание (HTMLAudioElement) и прочие звуки ядром идут как раньше. Патч защищён проверками API и молча пропускается на неожиданной структуре ядра.

---

## Session 18: Громкость трека из документа не участвовала в расчёте

| Баг | Причина | Фикс |
|---|---|---|
| Заранее настроенная в плейлисте громкость трека (`ps.volume`) не влияла на звучание — трек с настроенными 40% играл на 100% | Регрессия Session 16: стадия документа выпала из цепочки, считалось только `playlist × локальный трек × norm` | `ps.volume` — самостоятельный множитель: `effective = core global × playlist (EAR) × ps.volume × локальный трек × norm` (хелпер `getDocVolume`), все 8 мест расчёта обновлены |

Слайдер трека по-прежнему управляет только локальной ступенью (микширование локально, документ только читается — Session 16 не откатывается). `ps.volume` — база от ГМа: меняется в документе → сразу слышно всем клиентам. Радио (radio-engine) не тронуто — там серверная громкость осознанна.

---

## Session 19: Плавные края треков (фейд-ин в начале, фейд-аут в конце)

Настройка `fadeDuration` (client, ms, по умолчанию 1500, 0 — выкл).

- **Фейд-ин** — в патче `Sound#play`: `options.fade = max(core, fadeDuration)` — ядро строит пайплайн сразу с рампой к `options.volume` (= effective), первые сэмплы уже тихие. Резюмы после паузы/сика (`ps.pausedTime > 0.1`) фейд не получают — громкость у них и так была.
- **Фейд-аут естественного конца** — после `play()` автоматика Web Audio якорится прямо на аудио-часы: `setValueAtTime(effective, end − fade)` → `linearRamp(0.0001)`. Никаких JS-таймеров — работает при троттлинге фонового таба. Треки с `loop`/`repeat` не якорятся (естественного конца нет).
- **Фейд-аут при остановке** — патч `Sound#stop` для PlaylistSound-звуков: если вызывающий не попросил свой fade, подставляется `fadeDuration` (кнопка Stop, skip, stop с любого клиента; у каждого клиента фейдит локально). Паузы идут своим путём ядра и не трогаются.
- **Патч `Sound#fade`** — пока открыто окно фейд-ина, конкурирующие короткие ре-фейды ядра (`_onStart` сразу после play, `sync()` на каждом обновлении) растягиваются до конца окна, иначе срезали бы настроенный фейд-ин.
- **Защита от enforcement** — «окно фейда» (ramp + 300 мс) в `fadeWindows`: тик, health-check, reassert/assert пропускают звук с активной рампой. Ре-фейд-аут естественного конца вычисляется от позиции воспроизведения (`isEndFadingNow`) — без таймеров. Любая легальная перезапись gainNode (user intent, дрейф) сбрасывает окно и переякоряет end-fade (`rearmEndFade`), иначе трек щёлкнул бы на старом якоре.
- В `Sound#play` перед стартом сбрасываются остаточные автоматика/окна прошлых фейдов того же Sound — иначе старая рампа пережила бы рестарт и убила новый фейд-ин.

Радио не тронуто (там свои короткие фейды 250 мс).




## Session: Link Importer (тестовая версия 14.6.0)

### Архитектура
- Foundry v14 не исполняет esmodules на сервере (проверено по dist: esmodules грузит только клиентский view) → двухкомпонентная схема
- `service/ear-importer-service.mjs` — node-сервис на 127.0.0.1:44445: yt-dlp качает bestaudio в `Data/media/ear-imports`, кэш источник→файл в `service/cache.json`
- `scripts/link-importer.mjs` — клиент: перехват `/track` через `chatMessage` (GM only), POST на сервис, создание плейлиста «EAR Imports» и PlaylistSound с нормальным путём (нативный звук, без iframe)

### Разбор ссылок (как у Spotube)
- YouTube — прямая ссылка
- Spotify — oEmbed даёт название, далее `ytsearch1:название` (Spotube использует ISRC-first, у нас без API-ключа только fallback-путь)
- Произвольный текст — тот же ytsearch

### Грабли, уже решённые
- yt-dlp старше 90 дней + нет JS-рантайма → HTTP 403. Фикс: `pip install -U yt-dlp` + `--js-runtimes node` (зашито в сервис, `EAR_JS_RUNTIME` переопределяет)
- Foundry отдаёт `<Data>/media/...` по HTTP без авторизации (проверено curl 200), кастомная подпапка работает
- Без ffmpeg yt-dlp не конвертирует, но `-f bestaudio` качает одиночный формат (webm/opus) — браузеры играют, конвертация не нужна

### Не проверено (нужна сессия GM в браузере)
- Сам хук `chatMessage` в v14 и создание PlaylistSound через `createEmbeddedDocuments` — протестировать `/track <ссылка>` после F5

### Переработка: браузерный путь без сервиса (по требованию «ноль действий, ничего в Windows»)

- Планировщик задач и любые записи в Windows запрещены; серверный код модулей Foundry не исполняет — единственный способ «без сервера» это делать всё в клиенте
- Публичные Piped/Invidious проверены: почти все мертвы или не отдают стримы, НО yt.chocolatemoo53.com работает через invidious-companion: `/api/v1/videos` и `/api/v1/search` с CORS `*`, а `/latest_version?id=X&itag=140&local=true` редиректит на companion-прокси, который отдаёт `audio/mp4` с CORS `*`
- Список инстансов подтягивается на лету с `api.invidious.io` (тоже CORS `*`), chocolatemoo53 зашит как страховочный
- Цепочка клиента: resolveSource (YT id / Spotify oEmbed → запрос / текст) → поиск + ранжирование (Spotube-стиль: +3 название, +1 official, +2 official+название, −3 ролики длиннее 15 мин) → fetch latest_version (itag 140 m4a, фолбэк 251 webm) → blob → штатный `POST /upload` (source=data, target=media/ear-imports, поле upload; нужны права FILES_UPLOAD, GM) → PlaylistSound
- m4a и webm есть в AUDIO_FILE_EXTENSIONS (проверено в common/constants.mjs), загрузка и воспроизведение легальны
- Сервис с yt-dlp остаётся опциональным уровнем 1: если запущен — используется он, если нет — мгновенный фолбэк в браузер
- Проверено вне браузера (node, тот же код): поиск «Instant Crush» → ранжирование выбрало официальное видео → blob audio/mp4 5.25 MB. Осталось проверить в живой сессии: `POST /upload` с кукой GM и создание PlaylistSound

### Фикс: /track «не является командой чата»

- Симптом возникает, когда скрипт не загрузился в сеансе (мир без EAR или клиент не перезагружали) — старый вариант полагался на хук `chatMessage`, и при незагруженном скрипте Foundry честно отвечал «не команда»
- Переделано на штатный реестр `ChatLog.CHAT_COMMANDS.track` (v13+): /track теперь настоящая команда, fn возвращает false и не создаёт сообщение; готовность пишется в консоль как `[ear] link importer ready: /track registered`

### Фикс: CORS на редиректах стрима (домен sweetyhake.empyrea.fun)

- Открытие из лога браузера: инстансы дают CORS на /api/v1/*, но первый 302 у /latest_version идёт без ACAO, браузер требует заголовок на каждом прыжке → blob-скачивание из браузера невозможно (первая проверка смотрела только финальный ответ, это была моя ошибка)
- Решение: браузерный путь не качает файл, а создаёт PlaylistSound сразу на URL `${instance}/latest_version?id=X&itag=140&local=true` — у HTMLAudio CORS не проверяется, инстанс при каждом обращении выдаёт свежую подписанную ссылку. По сути трек становится постоянной потоковой ссылкой, как радио
- Побочное: у таких звуков не работает EAR-нормализация (fetch аудио требует CORS) и привязка к жизни инстанса; локальный сервис с yt-dlp при запуске по-прежнему кладёт настоящий файл
- Заодно: fetch на 127.0.0.1:44445 с https-страницы разрешён (loopback — не mixed content), так что сервис-уровень работает и с туннельного домена

### Фикс: валидация path у стрим-ссылки

- `DataModelValidationError: path does not have a valid file extension` — FilePathField требует расширение в конце строки (регекс `(\.ext)(\?.*)?$`), стрим оканчивался на `local=true`
- Решение: фрагмент `#.m4a` в конце URL — валидацию проходит, браузер фрагмент серверу не шлёт, маршрут инстанса не меняется
- Название для прямой YT-ссылки теперь добывается перебором инстансов (5xx у первого больше не даёт имени-идентификатора); fallback на videoId остался последним рубежом
- createSound: вместо try/catch с legacy-фолбэком проверка наличия API — ошибка валидации больше не маскируется

### Итог по браузерному пути: закрыт физикой, модуль вернулся к сервису

- Воспроизведение плейлистов идёт через WebAudio: sound.mjs ставит элементам `crossOrigin = "anonymous"`, значит URL обязан отдавать ACAO
- Проверены все безсервисные пути: (1) latest_version — первый 302 без ACAO; (2) прямые googlevideo-ссылки из API — 403, подписаны под IP инстанса; (3) Piped-инстансы — audioStreams пустые; (4) Cobalt — публичные инстансы мертвы или требуют ключ; (5) CORS-релеи (corsproxy.io — API-ключ, allorigins — таймаут на 3 МБ). Вывод: браузерный импорт без локального процесса невозможен
- Модель: сервис обязателен; ради «ноль действий без записей в Windows» в папке модуля лежит service/start-importer.bat — двойной клик, ничего не регистрируется
- Клиент: health-check (4 с) перед импортом, понятная ошибка если сервис не запущен; таймаут скачивания 10 мин; повторный импорт того же источника обновляет существующий звук (по description), а не дублирует
- Команда /track регистрируется в ChatLog.CHAT_COMMANDS, стрим-тир удалён
