/* OmniArchive · Проводник — типы файлов: разделы бокового меню, расширения и подписи. */

/** Разделы по типам (порядок = порядок в боковом меню). one — тип одного файла, gen — «нет …»
 *  (родительный падеж), group — родительская группа, basic — виден в меню всегда (остальные
 *  появляются, когда в них есть файлы: см. menuOf). */
export const CATEGORIES = [
  { id: 'image', title: 'Изображения', gen: 'изображений', one: 'Изображение', icon: 'image', basic: true,
    exts: 'png jpg jpeg jfif gif webp bmp ico svg avif tif tiff heic heif psd raw cr2 nef arw dng' },
  { id: 'document', title: 'Документы', gen: 'документов', one: 'Документ', icon: 'doc', basic: true,
    exts: 'doc docx docm dot dotx odt rtf txt md markdown tex log epub fb2 djvu pages wps' },
  { id: 'pdf', title: 'PDF', gen: 'PDF-файлов', one: 'Документ PDF', icon: 'pdf', exts: 'pdf xps oxps' },
  { id: 'sheet', title: 'Таблицы', gen: 'таблиц', one: 'Таблица', icon: 'sheet', exts: 'xls xlsx xlsm xlsb ods csv tsv numbers' },
  { id: 'slides', title: 'Презентации', gen: 'презентаций', one: 'Презентация', icon: 'slides', exts: 'ppt pptx pps ppsx odp key' },
  { id: 'html', title: 'HTML', gen: 'HTML-файлов', one: 'Веб-страница', group: 'code', exts: 'html htm xhtml shtml' },
  { id: 'css', title: 'CSS', gen: 'CSS-файлов', one: 'Таблица стилей', group: 'code', exts: 'css scss sass less styl' },
  { id: 'js', title: 'JavaScript', gen: 'файлов JavaScript', one: 'Скрипт', group: 'code', exts: 'js mjs cjs jsx ts tsx mts cts' },
  { id: 'python', title: 'Python', gen: 'файлов Python', one: 'Скрипт Python', group: 'code', exts: 'py pyw ipynb' },
  { id: 'code-other', title: 'Другой код', gen: 'файлов с кодом', one: 'Исходный код', group: 'code',
    exts: 'json jsonc json5 xml yaml yml toml ini cfg conf env properties c h cpp cc cxx hpp hh cs java kt kts go rs ' +
      'rb php swift dart lua r sql sh bash zsh fish ps1 psm1 bat cmd vb vbs pl scala groovy gradle vue svelte astro ' +
      'graphql gql proto cmake mk dockerfile makefile gitignore gitattributes editorconfig prettierrc eslintrc npmrc lock' },
  { id: 'app', title: 'Программы', gen: 'программ', one: 'Программа', icon: 'app',
    exts: 'exe msi msix msixbundle appx appxbundle com scr apk xapk aab jar dmg pkg deb rpm appimage' },
  { id: 'archive', title: 'Архивы', gen: 'архивов', one: 'Архив', icon: 'zip', exts: 'zip rar 7z tar gz tgz bz2 tbz2 xz txz zst lz lzma cab iso' },
  { id: 'audio', title: 'Аудио', gen: 'аудиофайлов', one: 'Аудио', icon: 'music', exts: 'mp3 wav flac ogg oga opus m4a aac wma aiff aif mid midi amr' },
  { id: 'video', title: 'Видео', gen: 'видео', one: 'Видео', icon: 'video', exts: 'mp4 m4v mkv avi mov wmv webm flv mpg mpeg 3gp ogv' },
  { id: 'font', title: 'Шрифты', gen: 'шрифтов', one: 'Шрифт', icon: 'font', exts: 'ttf otf woff woff2 eot fon' },
  { id: 'other', title: 'Другое', gen: 'файлов', one: 'Файл', icon: 'file', exts: '' },
];

/** Группы разделов (в меню — с вложенными разделами). */
export const GROUPS = {
  code: { id: 'code', title: 'Код', icon: 'code', gen: 'файлов с кодом' },
};

const byExt = new Map();
for (const c of CATEGORIES) for (const e of c.exts.split(' ')) if (e) byExt.set(e, c.id);
const byId = new Map(CATEGORIES.map((c) => [c.id, c]));

// Файлы без расширения, которые узнаются по имени
const BY_NAME = { dockerfile: 'code-other', makefile: 'code-other', procfile: 'code-other', readme: 'document', license: 'document', changelog: 'document' };

/** Расширение в нижнем регистре: "Отчёт.DOCX" → "docx", ".gitignore" → "gitignore", "README" → "". */
export function extOf(name) {
  const n = String(name || '');
  const i = n.lastIndexOf('.');
  if (i > 0) return n.slice(i + 1).toLowerCase().slice(0, 12);
  if (i === 0) return n.slice(1).toLowerCase().slice(0, 12);
  return '';
}

/** Раздел файла по имени. */
export function categoryOf(name) {
  const ext = extOf(name);
  if (ext && byExt.has(ext)) return byExt.get(ext);
  if (!ext) {
    const base = String(name || '').toLowerCase();
    if (BY_NAME[base]) return BY_NAME[base];
  }
  return 'other';
}

export const category = (id) => byId.get(id) || byId.get('other');
export const inGroup = (catId, groupId) => category(catId).group === groupId;

/** «Типы файлов» бокового меню: базовые разделы видны всегда, остальные (PDF, видео, код…) —
 *  когда в них есть файлы или раздел сейчас открыт (не пропадает из-под курсора, пока из него не
 *  ушли). count — Map(id раздела → число файлов), place — открытое место меню.
 *  → [{ place, title, icon, n, kids? }], у группы kids — её видимые разделы. */
export function menuOf(count, place) {
  const n = (id) => count.get(id) || 0;
  const shown = (c) => c.basic || n(c.id) > 0 || place === c.id;
  const out = [], groups = new Set();
  for (const c of CATEGORIES) {
    if (!c.group) {
      if (shown(c)) out.push({ place: c.id, title: c.title, icon: c.icon, n: n(c.id) });
      continue;
    }
    if (groups.has(c.group)) continue;
    groups.add(c.group);
    const g = GROUPS[c.group], all = CATEGORIES.filter((k) => k.group === g.id);
    const kids = all.filter(shown).map((k) => ({ place: k.id, title: k.title, n: n(k.id) }));
    if (kids.length || place === `group:${g.id}`) {
      out.push({ place: `group:${g.id}`, title: g.title, icon: g.icon, n: all.reduce((a, k) => a + n(k.id), 0), kids });
    }
  }
  return out;
}

// Подписи для частых типов (как в колонке «Тип» системного проводника)
const LABELS = {
  png: 'Изображение PNG', jpg: 'Изображение JPEG', jpeg: 'Изображение JPEG', jfif: 'Изображение JPEG', gif: 'Изображение GIF',
  webp: 'Изображение WebP', bmp: 'Точечный рисунок BMP', ico: 'Значок', svg: 'Векторное изображение SVG', avif: 'Изображение AVIF',
  heic: 'Фото HEIC', psd: 'Макет Photoshop', tif: 'Изображение TIFF', tiff: 'Изображение TIFF',
  doc: 'Документ Word 97–2003', docx: 'Документ Word', docm: 'Документ Word с макросами', odt: 'Документ OpenDocument',
  rtf: 'Документ RTF', txt: 'Текстовый документ', md: 'Документ Markdown', markdown: 'Документ Markdown', log: 'Журнал',
  epub: 'Книга EPUB', fb2: 'Книга FB2', djvu: 'Документ DjVu', tex: 'Документ LaTeX',
  pdf: 'Документ PDF', xps: 'Документ XPS',
  xls: 'Таблица Excel 97–2003', xlsx: 'Таблица Excel', xlsm: 'Таблица Excel с макросами', ods: 'Таблица OpenDocument',
  csv: 'Таблица CSV', tsv: 'Таблица TSV',
  ppt: 'Презентация PowerPoint 97–2003', pptx: 'Презентация PowerPoint', ppsx: 'Демонстрация PowerPoint', odp: 'Презентация OpenDocument',
  html: 'Веб-страница HTML', htm: 'Веб-страница HTML', css: 'Таблица стилей CSS', scss: 'Таблица стилей SCSS',
  sass: 'Таблица стилей Sass', less: 'Таблица стилей Less',
  js: 'Скрипт JavaScript', mjs: 'Модуль JavaScript', cjs: 'Модуль CommonJS', jsx: 'Компонент JSX', ts: 'Скрипт TypeScript',
  tsx: 'Компонент TSX', py: 'Скрипт Python', ipynb: 'Блокнот Jupyter',
  json: 'Данные JSON', xml: 'Документ XML', yaml: 'Данные YAML', yml: 'Данные YAML', toml: 'Настройки TOML', ini: 'Файл настроек',
  c: 'Исходный код C', cpp: 'Исходный код C++', h: 'Заголовок C', cs: 'Исходный код C#', java: 'Исходный код Java',
  kt: 'Исходный код Kotlin', go: 'Исходный код Go', rs: 'Исходный код Rust', rb: 'Скрипт Ruby', php: 'Скрипт PHP',
  swift: 'Исходный код Swift', sql: 'Запрос SQL', sh: 'Сценарий оболочки', ps1: 'Сценарий PowerShell',
  bat: 'Пакетный файл Windows', cmd: 'Сценарий команд Windows', vue: 'Компонент Vue', svelte: 'Компонент Svelte',
  exe: 'Приложение', msi: 'Установщик Windows', msix: 'Пакет приложения', appx: 'Пакет приложения', apk: 'Приложение Android',
  jar: 'Программа Java', dmg: 'Образ macOS', deb: 'Пакет Debian',
  zip: 'Архив ZIP', rar: 'Архив RAR', '7z': 'Архив 7-Zip', tar: 'Архив TAR', gz: 'Архив GZip', iso: 'Образ диска',
  mp3: 'Аудио MP3', wav: 'Аудио WAV', flac: 'Аудио FLAC', ogg: 'Аудио OGG', m4a: 'Аудио M4A', aac: 'Аудио AAC',
  mp4: 'Видео MP4', mkv: 'Видео MKV', avi: 'Видео AVI', mov: 'Видео QuickTime', webm: 'Видео WebM', wmv: 'Видео WMV',
  ttf: 'Шрифт TrueType', otf: 'Шрифт OpenType', woff: 'Веб-шрифт WOFF', woff2: 'Веб-шрифт WOFF2',
};

/** «Тип» файла для колонки списка и карточки: "Изображение PNG", "Документ Word"… */
export function typeLabel(name) {
  const ext = extOf(name);
  if (LABELS[ext]) return LABELS[ext];
  const c = category(categoryOf(name));
  if (!ext) return c.id === 'other' ? 'Файл' : c.one;
  return `${c.one} ${ext.toUpperCase()}`;
}

/** Короткая метка на значке файла: "PDF", "HTML", "EXE". */
export const badgeOf = (name) => (extOf(name) || 'файл').toUpperCase().slice(0, 5);

const THUMBS = new Set('png jpg jpeg jfif gif webp bmp ico svg avif'.split(' '));
const VIDEO = new Set('mp4 m4v webm ogv mov mkv'.split(' '));
const AUDIO = new Set('mp3 wav ogg oga opus flac m4a aac'.split(' '));
const TEXT = new Set('txt md markdown log csv tsv tex rtf svg xml'.split(' '));
// Открытие по умолчанию запускает программу или сценарий — спрашиваем подтверждение
const RUNNABLE = new Set(('exe msi msix msixbundle appx appxbundle com scr bat cmd vbs vbe js jse wsf wsh hta jar reg lnk ' +
  'cpl msc pif application ps1 psm1').split(' '));

export const canThumb = (name) => THUMBS.has(extOf(name));
export const canPlay = (name) => (VIDEO.has(extOf(name)) ? 'video' : AUDIO.has(extOf(name)) ? 'audio' : null);
export const isRunnable = (name) => RUNNABLE.has(extOf(name));
/** Можно показать содержимым как текст (код, разметка, простой текст). */
export const isTextual = (name) => TEXT.has(extOf(name)) || category(categoryOf(name)).group === 'code';
