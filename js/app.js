/* OmniArchive — точка входа: каркас приложения и модули разделов.
 *
 * Раздел без модуля показывает заглушку «Раздел в разработке». Чтобы подключить раздел,
 * создайте js/sections/<id>/index.js и добавьте его в modules ниже (id — из js/shell/sections.js).
 * OmniArchive — только настольная программа (Tauri): окно (#app в index.html) скрыто и открывается,
 * только когда есть мост к нативной части; в обычном браузере страница остаётся пустой.
 */
import { desktop } from './core/desktop.js';
import { createShell } from './shell/shell.js';
import explorer from './sections/explorer/index.js';
import notes from './sections/notes/index.js';
import chats from './sections/chats/index.js';
import archive from './sections/archive/index.js';
import planner from './sections/planner/index.js';
import stats from './sections/stats/index.js';

if (desktop) {
  document.getElementById('app').hidden = false;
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
}
