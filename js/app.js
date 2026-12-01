/* OmniArchive — точка входа: каркас приложения и модули разделов.
 *
 * Раздел без модуля показывает заглушку «Раздел в разработке». Чтобы подключить раздел,
 * создайте js/sections/<id>/index.js и добавьте его в modules ниже (id — из js/shell/sections.js).
 * OmniArchive — только настольная программа (Tauri): открытая в обычном браузере страница вместо
 * каркаса показывает, где её скачать.
 */
import { desktop } from './core/desktop.js';
import { icon } from './core/icons.js';
import { createShell } from './shell/shell.js';
import explorer from './sections/explorer/index.js';
import notes from './sections/notes/index.js';
import chats from './sections/chats/index.js';
import archive from './sections/archive/index.js';
import planner from './sections/planner/index.js';
import stats from './sections/stats/index.js';

const RELEASES = 'https://github.com/miilxxwizi/OmniArchive/releases/latest';

if (desktop) {
  createShell({
    modules: {
      explorer, // Проводник — локальное хранилище файлов
      notes, // Заметки — страницы, словарь терминов, командная работа
      chats, // Чаты с ИИ — диалоги с локальными моделями, плагины, история запросов
      archive, // Архив — веб-архив и копилка: ссылки, статьи, код, промпты, референсы, цитаты
      planner, // Планы и задачи — канбан и список, сроки, приоритеты, вложения из других разделов
      stats, // Статистика — тайм-трекер занятий, дашборд, таймлайн дня и журнал сессий
    },
  });
} else {
  desktopOnly();
}

/** Страницу открыли не в программе, а в браузере: веб-версии у OmniArchive нет. */
function desktopOnly() {
  const app = document.getElementById('app');
  app.className = 'desktop-only';
  app.innerHTML =
    '<div class="do-card">' +
    `<div class="do-mark">${icon('logo')}</div>` +
    '<h1 class="do-title">OmniArchive — настольная программа</h1>' +
    '<p class="do-text">Она работает в Windows и Linux: файлы, заметки, локальные модели и распознавание речи — ' +
    'на вашем компьютере, без облака. В браузере OmniArchive не открывается.</p>' +
    `<a class="btn btn-primary" href="${RELEASES}" rel="noopener">Скачать OmniArchive</a>` +
    '</div>';
}
