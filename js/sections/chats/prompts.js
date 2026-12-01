/* OmniArchive · Чаты с ИИ — промпты быстрых ответов и чатов (без DOM: проверяется в Node,
 * tests/actions.test.mjs).
 *
 * Скорость держится на кэше промптов движка: начало запроса, совпавшее с уже прочитанным, заново не
 * читается. Поэтому начало у всех запросов одно — инструмент app_command (его ставит шаблон модели)
 * и неизменный системный текст ASSISTANT_SYSTEM: быстрые ответы в любом разделе и чаты. Движок читает
 * его один раз (прогрев при запуске — models.registerPrefix) и дальше берёт из кэша: на процессоре
 * секунда вместо двадцати. Всё, что меняется, — раздел, дата, «коротко» — стоит в начале последнего
 * сообщения пользователя (contextLine) и в историю не пишется.
 */
import { SECTIONS } from '../../shell/sections.js';
import { TOOL_HINT, NO_TOOLS_HINT } from './actions.js';

/** Общий системный текст помощника (без слов об инструментах). */
export const ASSISTANT_BASE =
  'Ты — ИИ-помощник приложения OmniArchive и работаешь локально, прямо на компьютере пользователя, без интернета. ' +
  'Отвечай на языке пользователя (по умолчанию — по-русски), точно и по делу; если чего-то не знаешь — так и скажи. ' +
  'Оформляй ответы в Markdown: списки, таблицы, код — в блоках с указанием языка. ' +
  'В начале сообщения пользователя в квадратных скобках — где он сейчас и какое сегодня число; эту строку не повторяй и на неё не отвечай. ' +
  'Если там сказано «коротко», пользователь ждёт ответ, не отрываясь от работы: ответь в несколько предложений или коротким списком, если не просят подробнее.';

/** Начало всех запросов с инструментом app_command — быстрые ответы и обычные чаты. */
export const ASSISTANT_SYSTEM = `${ASSISTANT_BASE} ${TOOL_HINT}`;

/** Запасной путь без инструментов (шаблон модели их не умеет или модель упорно зовёт инструмент). */
export const PLAIN_SYSTEM = `${ASSISTANT_BASE} ${NO_TOOLS_HINT}`;

const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Строка контекста в начале последнего сообщения пользователя: «[раздел «Заметки» (…) · суббота,
 * 28 ноября 2026 г. · коротко]». place — id раздела, 'chat' — чат, иначе главный экран; quick —
 * быстрый ответ над ИИ-панелью; textOnly — ответить текстом, без действий в приложении.
 */
export function contextLine({ place = null, quick = false, textOnly = false, now = new Date() } = {}) {
  const s = place && place !== 'chat' ? SECTIONS.find((x) => x.id === place) : null;
  const where = place === 'chat' ? 'чат' : s ? `раздел «${s.title}» (${lower(s.desc)})` : 'главный экран';
  const parts = [where, now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })];
  if (quick) parts.push('коротко');
  if (textOnly) parts.push('ответь текстом, без действий в приложении');
  return `[${parts.join(' · ')}]`;
}

/** Сообщения запроса: строка контекста — в начале последнего сообщения пользователя. */
export function withContext(messages, line) {
  const out = messages.map((m) => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === 'user') { out[i].content = `${line}\n\n${out[i].content}`; break; }
  }
  return out;
}

/** Вызов инструмента, написанный текстом (при tool_choice: 'none' модель иногда так делает), — убрать. */
export const stripToolText = (s) => String(s || '').replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '').trim();

/** Ход чтения промпта → проценты для «Читаю запрос… N %» или null, если читать почти нечего. */
export function readingPct({ processed = 0, total = 0, cache = 0 } = {}) {
  const left = total - cache;
  if (left < 96 || processed >= total) return null;
  return Math.max(0, Math.min(99, Math.round(((processed - cache) / left) * 100)));
}
