/* OmniArchive · Чаты с ИИ — плагины: дополнительные локальные модели и инструменты.
 *
 * Инструменты (tool) связывают чат с другими функциями приложения: запуск приложений из ответа,
 * сохранение в Проводник и в Заметки (через те же команды, что понимает ИИ-панель). Режимы (mode)
 * задают модели роль — переводчик, редактор, программист. Модели (model) скачиваются с Hugging Face
 * тем же загрузчиком, что и в окне «Локальные модели», и появляются в выборе модели.
 * Установленные инструменты и режимы хранятся в документе раздела 'plugins'.
 */
import { createBus } from '../../core/util.js';
import { norm } from './model.js';

const hf = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;

export const KINDS = { tool: 'Инструмент', mode: 'Режим', model: 'Модель' };

const APP_SYSTEM = 'Ты — генератор небольших веб-приложений. Когда пользователь описывает приложение (калькулятор, таймер, игру, ' +
  'форму, трекер), ответь одним полным HTML-файлом от <!doctype html> до </html> в блоке ```html: разметка, стили в <style>, ' +
  'логика в <script>, без внешних библиотек и без запросов в интернет. Интерфейс — на русском, аккуратный, удобный, в тёмной теме. ' +
  'Перед кодом — одно короткое предложение о том, что сделано; после кода — ничего. Если пользователь просит доработать ' +
  'приложение — снова пришли файл целиком.';

export const PLUGINS = [
  {
    id: 'app-builder', kind: 'tool', icon: 'app', name: 'Генератор приложений',
    desc: 'Модель собирает небольшие приложения одним HTML-файлом — калькуляторы, таймеры, игры, формы. Готовое приложение запускается прямо в чате и сохраняется в Проводник.',
    note: 'Добавляет режим «Приложение» и кнопку «Запустить» у HTML-кода',
    tags: 'приложение программа html игра калькулятор таймер сайт генерация код',
    caps: ['run-html'],
    mode: { label: 'Приложение', icon: 'app', system: APP_SYSTEM, hint: 'Опишите приложение — например, «таймер помидора с паузой и звуком»' },
  },
  {
    id: 'explorer-link', kind: 'tool', icon: 'folder', name: 'Связь с Проводником',
    desc: 'Сохраняет ответы и фрагменты кода файлами во встроенный Проводник одним нажатием — они сами разложатся по разделам.',
    note: 'Кнопка «В Проводник» у ответов и блоков кода',
    tags: 'проводник файл сохранить хранилище документ код',
    caps: ['save-explorer'],
  },
  {
    id: 'notes-link', kind: 'tool', icon: 'notes', name: 'Связь с Заметками',
    desc: 'Превращает ответ модели в заметку: заголовки, списки и код переносятся в раздел «Заметки».',
    note: 'Кнопка «В заметку» у ответов',
    tags: 'заметки заметка конспект сохранить страница',
    caps: ['save-note'],
  },
  {
    id: 'translator', kind: 'mode', icon: 'globe', name: 'Переводчик',
    desc: 'Переводит текст между языками, сохраняя смысл, стиль и форматирование.',
    tags: 'перевод язык английский переводчик translate',
    mode: {
      label: 'Переводчик', icon: 'globe', hint: 'Вставьте текст — переведу на английский, а с других языков на русский',
      system: 'Ты — профессиональный переводчик. Переводи текст пользователя: с русского — на английский, с любого другого языка — на русский, если не попросили иначе. Сохраняй смысл, стиль и форматирование. Отвечай только переводом, без пояснений, если о них не просили.',
    },
  },
  {
    id: 'editor', kind: 'mode', icon: 'pencil', name: 'Редактор текста',
    desc: 'Исправляет орфографию и пунктуацию, улучшает стиль, сокращает или расширяет текст.',
    tags: 'редактор текст ошибки орфография стиль грамматика',
    mode: {
      label: 'Редактор', icon: 'pencil', hint: 'Вставьте текст — исправлю ошибки и подтяну стиль',
      system: 'Ты — литературный редактор. Исправляй орфографию, пунктуацию и стиль текста пользователя, сохраняя смысл и тон. Сначала дай исправленный текст, затем коротко перечисли главные правки.',
    },
  },
  {
    id: 'coder', kind: 'mode', icon: 'code', name: 'Помощник программиста',
    desc: 'Пишет и объясняет код, находит ошибки и предлагает улучшения.',
    tags: 'код программирование ошибка python javascript отладка программист',
    mode: {
      label: 'Программист', icon: 'code', hint: 'Опишите задачу или вставьте код с ошибкой',
      system: 'Ты — опытный программист. Отвечай по делу: код — в блоках с указанием языка, с краткими пояснениями. Указывай на ошибки, крайние случаи и возможные улучшения.',
    },
  },
  {
    id: 'teacher', kind: 'mode', icon: 'book', name: 'Объясни просто',
    desc: 'Объясняет сложные темы простыми словами — с примерами из жизни и кратким итогом.',
    tags: 'учитель объяснение обучение просто пример',
    mode: {
      label: 'Объясни просто', icon: 'book', hint: 'Спросите о сложной теме — объясню на пальцах',
      system: 'Объясняй сложные вещи простыми словами, как терпеливый учитель: короткие абзацы, примеры из жизни, без лишних терминов. В конце — итог в одном-двух предложениях.',
    },
  },
  {
    id: 'qwen2.5-coder-7b', kind: 'model', icon: 'cpu', name: 'Qwen2.5 Coder 7B', tag: 'Для кода',
    desc: 'Пишет код и приложения заметно лучше обычных моделей — лучший выбор в паре с «Генератором приложений».',
    tags: 'модель код программирование приложения qwen coder',
    size: 4683074336, ram: 10, file: 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf', url: hf('bartowski/Qwen2.5-Coder-7B-Instruct-GGUF', 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf'),
  },
  {
    id: 'qwen2.5-coder-3b', kind: 'model', icon: 'cpu', name: 'Qwen2.5 Coder 3B', tag: 'Лёгкая',
    desc: 'Компактная модель для кода: быстро отвечает даже без видеокарты.',
    tags: 'модель код программирование qwen coder лёгкая',
    size: 1929903360, ram: 6, file: 'Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf', url: hf('bartowski/Qwen2.5-Coder-3B-Instruct-GGUF', 'Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf'),
  },
  {
    id: 'deepseek-r1-qwen-7b', kind: 'model', icon: 'cpu', name: 'DeepSeek R1 Distill 7B', tag: 'Рассуждает',
    desc: 'Сначала рассуждает шаг за шагом, потом отвечает: математика, логика, сложные вопросы.',
    tags: 'модель рассуждение математика логика deepseek r1',
    size: 4683073504, ram: 10, file: 'DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf', url: hf('bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF', 'DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf'),
  },
  {
    id: 'phi-4-mini', kind: 'model', icon: 'cpu', name: 'Phi-4 mini',
    desc: 'Компактная модель Microsoft: логика, код и тексты на английском.',
    tags: 'модель microsoft phi английский',
    size: 2491874688, ram: 6, file: 'microsoft_Phi-4-mini-instruct-Q4_K_M.gguf', url: hf('bartowski/microsoft_Phi-4-mini-instruct-GGUF', 'microsoft_Phi-4-mini-instruct-Q4_K_M.gguf'),
  },
  {
    id: 'qwen3-coder-30b', kind: 'model', icon: 'cpu', name: 'Qwen3 Coder 30B-A3B', tag: 'Мощная',
    desc: 'Самая сильная модель для кода в списке. Работает быстро благодаря архитектуре MoE, но нужен мощный компьютер.',
    tags: 'модель код программирование qwen coder мощная moe',
    size: 18556689568, ram: 32, file: 'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf', url: hf('unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF', 'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf'),
  },
];

/** Подходит ли плагин под поиск (название, описание, метки). */
export function matches(p, query) {
  const q = norm(query).trim();
  if (!q) return true;
  const hay = norm(`${p.name} ${p.desc} ${p.tags || ''} ${KINDS[p.kind]}`);
  return q.split(/\s+/).every((w) => hay.includes(w));
}

export function createPlugins(store, models) {
  const bus = createBus();
  models.addCatalog(PLUGINS.filter((p) => p.kind === 'model'));
  const state = () => store.doc('plugins', { installed: {} });
  const get = (id) => PLUGINS.find((p) => p.id === id) || null;
  const changed = () => bus.emit('change');
  models.on(changed);
  models.onProgress((id) => { if (get(id)) bus.emit('progress', id); });

  const api = {
    list: PLUGINS,
    get,
    on: (fn) => bus.on('change', fn),
    onProgress: (fn) => bus.on('progress', fn),

    installed(id) {
      const p = get(id);
      if (!p) return false;
      return p.kind === 'model' ? models.isInstalled(id) : !!(state().installed || {})[id];
    },
    /** Ход загрузки модели-плагина: { received, total } или null. */
    progress: (id) => models.progress(id),
    /** Можно ли загрузить: модели — только в настольном приложении. */
    canInstall: (p) => p.kind !== 'model' || models.canManage,

    install(id) {
      const p = get(id);
      if (!p) return;
      if (p.kind === 'model') { models.download(id); return; }
      const s = state();
      store.setDoc('plugins', { ...s, installed: { ...(s.installed || {}), [id]: Date.now() } });
      changed();
    },
    cancel(id) { models.cancel(id); },
    /** Удалить: инструмент и режим — выключаются, модель — удаляется с диска. */
    uninstall(id) {
      const p = get(id);
      if (!p) return;
      if (p.kind === 'model') {
        const m = models.installed.find((x) => x.catalogId === id);
        if (m) models.remove(m.id);
        return;
      }
      const s = state();
      const installed = { ...(s.installed || {}) };
      delete installed[id];
      store.setDoc('plugins', { ...s, installed });
      changed();
    },

    /** Есть ли установленный инструмент с этой возможностью ('run-html', 'save-explorer', 'save-note'). */
    has: (cap) => PLUGINS.some((p) => p.caps && p.caps.includes(cap) && api.installed(p.id)),
    /** Режимы, доступные в чате: установленные режимы и «Приложение» из генератора приложений. */
    modes: () => PLUGINS.filter((p) => p.mode && api.installed(p.id)),
    count: () => PLUGINS.filter((p) => api.installed(p.id)).length,
  };
  return api;
}
