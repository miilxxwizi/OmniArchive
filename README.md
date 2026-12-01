<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="112" alt="">

# OmniArchive

**Рабочее пространство с локальным ИИ**: файлы, заметки, чаты с моделью, веб-архив, задачи и тайм-трекер в одном окне.
Модели и распознавание речи работают на вашем компьютере — без облака, подписок и отправки данных.

[![Проверка](https://github.com/miilxxwizi/OmniArchive/actions/workflows/ci.yml/badge.svg)](https://github.com/miilxxwizi/OmniArchive/actions/workflows/ci.yml)
[![Выпуск](https://img.shields.io/github/v/release/miilxxwizi/OmniArchive?label=%D0%B2%D0%B5%D1%80%D1%81%D0%B8%D1%8F&color=2f81f7)](https://github.com/miilxxwizi/OmniArchive/releases/latest)
[![Лицензия: MIT](https://img.shields.io/badge/%D0%BB%D0%B8%D1%86%D0%B5%D0%BD%D0%B7%D0%B8%D1%8F-MIT-green)](LICENSE)
![Windows и Linux](https://img.shields.io/badge/Windows%20%C2%B7%20Linux-x64-555)

[**Скачать**](https://github.com/miilxxwizi/OmniArchive/releases/latest) · [Возможности](#возможности) · [Установка](#установка) · [Для разработчиков](#для-разработчиков) · [English](README.en.md)

<img src="docs/screenshots/home.png" alt="Главный экран OmniArchive" width="880">

</div>

## Почему OmniArchive

- **Всё в одном окне.** Шесть разделов — Проводник, Заметки, Чаты с ИИ, Архив, Планы и задачи, Статистика — и общая ИИ-панель внизу, которая понимает команды для любого из них.
- **ИИ без интернета.** Языковые модели запускает [llama.cpp](https://github.com/ggml-org/llama.cpp) прямо на компьютере; распознавание речи (GigaAM-v3 для русского, Whisper для других языков) встроено в программу и работает сразу после установки.
- **Говорите, а не кликайте.** «Напомни завтра позвонить Ивану», «Засеки время, я сел учить английский», «Сохрани это в архив в категорию Статьи» — разделы выполняют такие просьбы сами, даже без модели. Остальное получает модель: она отвечает или переводит просьбу в команду нужного раздела.
- **Ваши данные — ваши.** Всё хранится в папке программы на диске. Интернет нужен только чтобы один раз скачать движок и модель и чтобы сохранять в Архив страницы сайтов.

## Возможности

| | |
|---|---|
| **📁 Проводник** — встроенное хранилище файлов. Любой файл открывается прямо в программе: Word, Excel, PowerPoint, PDF, EPUB, картинки (в том числе PSD, RAW, HEIC), видео, звук, архивы, код с подсветкой. «Кратко о файле» — без ИИ. | <img src="docs/screenshots/explorer.png" alt="Проводник" width="420"> |
| **📝 Заметки** — блочный редактор с меню «/», таблицами, графиками и картинками; словарь терминов с подсветкой в тексте; совместная работа по локальной сети или VPN. Модель пишет и дорабатывает страницы по просьбе. | <img src="docs/screenshots/notes.png" alt="Заметки" width="420"> |
| **💬 Чаты с ИИ** — диалоги с локальными моделями, плагины (переводчик, редактор, программист, «объясни просто», генератор приложений), «История» запросов из всех разделов. Приложения из ответов запускаются в песочнице. | <img src="docs/screenshots/chats.png" alt="Чаты с ИИ" width="420"> |
| **🗄️ Архив** — копилка ссылок, статей с офлайн-копиями в режиме чтения, кода, промптов, цитат и референсов. Группы на объёмной ленте, выжимки и теги от модели или по правилам, поиск по `#тегам`. | <img src="docs/screenshots/archive.png" alt="Архив" width="420"> |
| **✅ Планы и задачи** — канбан и список, проекты, сроки из речи («до пятницы», «завтра в 15:00»), приоритеты, подзадачи от модели, вложения из других разделов. | <img src="docs/screenshots/planner.png" alt="Планы и задачи" width="420"> |
| **⏱️ Статистика** — тайм-трекер: таймер и помодоро, таймлайн дня, журнал сессий, обзор за день, неделю и месяц, активность в приложении. | <img src="docs/screenshots/stats.png" alt="Статистика" width="420"> |

### ИИ-панель и голосовой ввод

Одна панель внизу для всего: текст, файлы, фото и голос. Диктовка видна по ходу речи, а по окончании выбранная модель вычитывает текст — исправляет ошибочно распознанные слова и знаки препинания. Пока вы говорите, звук компьютера становится вдвое тише.

| Просьба | Что произойдёт |
|---|---|
| «Напомни мне завтра в 9 утра позвонить врачу» | задача в Планах со сроком на завтра, 09:00 |
| «Засеки время, я сел учить английский» | таймер Статистики для занятия «Английский» |
| «Создай заметку «Идеи для отпуска»: море, горы, палатка» | новая заметка со списком |
| «Сохрани это в архив в категорию Статьи» + ссылка | статья с офлайн-копией, выжимкой и тегами |
| «Открой последний PDF» | файл из Проводника — в окне просмотра |
| «Объясни, что такое замыкание в JavaScript» | быстрый ответ модели прямо над панелью |
| «Удали её» (после «Открой заметку X») | модель помнит разговор и удалит именно эту заметку |

## Установка

### Windows 10 и 11 (x64)

Скачайте со [страницы выпуска](https://github.com/miilxxwizi/OmniArchive/releases/latest):

- **`OmniArchive-Setup-<версия>.exe`** — установщик: ставит программу для текущего пользователя (права администратора не нужны), добавляет ярлыки в «Пуск» и на рабочий стол;
- **`OmniArchive-<версия>-portable.exe`** — та же программа одним файлом без установки, можно запускать с флешки.

Или одной командой в PowerShell — скачает последний установщик, сверит контрольную сумму и установит:

```powershell
irm https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.ps1 | iex
```

### Linux (x86_64)

Ubuntu 22.04+, Debian 12+, Linux Mint 21+, Fedora 36+, openSUSE и другие дистрибутивы с glibc 2.35+. Одной командой — скрипт сам выберет `.deb`, `.rpm` или AppImage и сверит контрольную сумму:

```bash
curl -fsSL https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.sh | bash
```

Или вручную, со [страницы выпуска](https://github.com/miilxxwizi/OmniArchive/releases/latest):

```bash
sudo apt install ./OmniArchive_<версия>_amd64.deb          # Ubuntu, Debian, Mint
sudo dnf install ./OmniArchive-<версия>-1.x86_64.rpm       # Fedora
sudo zypper install --allow-unsigned-rpm ./OmniArchive-<версия>-1.x86_64.rpm   # openSUSE
chmod +x OmniArchive_<версия>_amd64.AppImage && ./OmniArchive_<версия>_amd64.AppImage   # любой дистрибутив
```

### Первый запуск и локальный ИИ

1. **Голосовой ввод** работает сразу — кнопка с микрофоном в ИИ-панели. Язык диктовки выбирается в окне «Локальные модели» (кнопка внизу боковой панели).
2. **Ответы и действия модели**: в окне «Локальные модели» нажмите «Для процессора» (или «Для видеокарты», если есть видеокарта с Vulkan) — скачается движок llama.cpp (≈ 25–40 МБ). Затем скачайте модель: **Qwen3.5 4B** — лучший выбор для большинства компьютеров, **Qwen3.5 2B** — для слабых. Подойдёт и свой файл `.gguf`.

| | Минимум | Рекомендуется |
|---|---|---|
| Память | 8 ГБ ОЗУ | 16 ГБ ОЗУ |
| Диск | 1 ГБ (программа) + 1,3 ГБ (модель 2B) | 4 ГБ |
| Видеокарта | не нужна | с поддержкой Vulkan — ответы модели в разы быстрее |

Данные хранятся в `%LOCALAPPDATA%\com.omniarchive.app` (Windows) и `~/.local/share/com.omniarchive.app` (Linux). Обновление их не затрагивает; при удалении программы они остаются, если не отметить их удаление в деинсталляторе.

## Для разработчиков

Интерфейс — чистые HTML, CSS и JavaScript (ES-модули, без сборщика и npm-библиотек), оболочка и всё тяжёлое — [Tauri 2](https://tauri.app) на Rust.

### Быстрый старт

Нужны [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) (stable), а также:

- **Windows** — [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) с компонентом «Разработка классических приложений на C++»;
- **Linux** — системные библиотеки Tauri (для Ubuntu и Debian ниже, для других — [список Tauri](https://tauri.app/start/prerequisites/#linux)):

  ```bash
  sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
    libxdo-dev libayatana-appindicator3-dev libssl-dev libgomp1
  ```

```bash
git clone https://github.com/miilxxwizi/OmniArchive.git
cd OmniArchive
npm ci
npm start          # программа в режиме разработки
```

При первом запуске `npm start` скачивает и встраивает распознавание речи (≈ 520 МБ, один раз, с проверкой SHA-256). OmniArchive — только настольная программа: веб-версии нет, а открытая в браузере страница лишь предлагает скачать программу.

Режим разработки работает с теми же папками данных, что и установленная программа. Чтобы проверять изменения, не трогая свои данные, создайте в корне проекта `dev.json` с текстом `{ "identifier": "com.omniarchive.dev" }` и запускайте копию со своими папками: `npm start -- --config dev.json`.

### Команды

| Команда | Что делает |
|---|---|
| `npm start` | программа в режиме разработки |
| `npm test` | автотесты веб-части (`node --test`, без браузера и зависимостей) |
| `cargo test --lib` (в `src-tauri`) | тесты Rust-части |
| `npm run dist` | установщики в `dist/`: на Windows — Setup и portable `.exe`, на Linux — `.deb`, `.rpm`, AppImage |
| `npm run stt` | только подготовить файлы распознавания речи |

### Устройство проекта

```text
index.html, css/           каркас окна и стили (токены темы — css/base.css)
js/app.js                  точка входа: список разделов
js/shell/                  общий каркас: боковая панель, ИИ-панель, голосовой ввод, локальные модели
js/sections/<раздел>/      шесть разделов: index.js — службы, ui.js — окно (грузится при первом открытии)
src-tauri/src/             Rust: хранилища разделов, движок моделей (llm.rs), распознавание речи (stt*.rs)
scripts/                   сборка: tauri.js, подготовка распознавания речи (stt.js), установщики
tests/                     автотесты веб-части
```

Каждый раздел — модуль с контрактом `{ styles, init(ctx), preload, mount(root, ctx) }`; разделы общаются через `ctx` (команды ИИ-панели, публикация объектов для ссылок, уведомления). Подробное устройство, правила и соглашения — в [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (его читают и ИИ-помощники), порядок работы над изменениями — в [CONTRIBUTING.md](CONTRIBUTING.md).

### Выпуск версии

`git tag v1.2.3 && git push origin v1.2.3` — GitHub Actions соберёт установщики для Windows и Linux, проверит пакет на чистой Ubuntu и опубликует выпуск с контрольными суммами ([release.yml](.github/workflows/release.yml)). Каждое изменение проверяет [ci.yml](.github/workflows/ci.yml): тесты веб-части, Rust на Linux и Windows и распознавание настоящей речи на Linux.

## Участие

Вопросы, ошибки и идеи — в [Issues](https://github.com/miilxxwizi/OmniArchive/issues), изменения — через pull request (см. [CONTRIBUTING.md](CONTRIBUTING.md)). Об уязвимостях — по [SECURITY.md](SECURITY.md).

## Сторонние компоненты

| Компонент | Лицензия | Где |
|---|---|---|
| [Tauri](https://tauri.app) | MIT / Apache-2.0 | оболочка приложения |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | MIT | движок языковых моделей (скачивается по кнопке) |
| [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), [ggml](https://github.com/ggml-org/ggml) | MIT | распознавание речи (встроено) |
| [GigaAM-v3](https://github.com/salute-developers/GigaAM) | MIT | русская речь |
| [Whisper](https://github.com/openai/whisper) | MIT | речь на других языках |
| [Silero VAD](https://github.com/snakers4/silero-vad) | MIT | поиск речи в записи |
| Модели Qwen3.5, Gemma и др. | лицензии авторов | скачиваются по выбору пользователя |

## Лицензия

[MIT](LICENSE) © 2026 miilxxwizi
