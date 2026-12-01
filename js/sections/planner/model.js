/* OmniArchive · Планы и задачи — задачи, колонки, проекты; поиск, сортировки, порядок карточек.
 *
 * Задача: { id, title, desc, status (id колонки), project (id или ''), priority (0–3),
 *   due ('ГГГГ-ММ-ДД' или ''), time ('ЧЧ:ММ' или ''), subtasks: [{ id, text, done }],
 *   links: [{ section, id, title, sub, icon, at }] — файлы Проводника, заметки, материалы Архива и чаты,
 *   order (меньше — выше в колонке), created, updated, doneAt, source ('manual' | 'ai' | 'drop') }.
 * Колонка: { id, name, done? } — задачи в колонке с done считаются выполненными.
 * Проект: { id, name, created }.
 */
import { stemWord } from '../explorer/intents.js';
import { daysLeft, normTime } from './dates.js';

export const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const DEFAULT_COLUMNS = () => [
  { id: 'todo', name: 'Запланировано' },
  { id: 'doing', name: 'В работе' },
  { id: 'done', name: 'Готово', done: true },
];

/** Приоритеты: 0 — нет, 1 — низкий, 2 — средний, 3 — высокий. */
export const PRIORITIES = [
  { v: 3, label: 'Высокий' },
  { v: 2, label: 'Средний' },
  { v: 1, label: 'Низкий' },
  { v: 0, label: 'Без приоритета' },
];
export const prioLabel = (v) => (PRIORITIES.find((p) => p.v === v) || PRIORITIES[3]).label;

export const MAX_TITLE = 300;
export const MAX_SUBTASKS = 60;

export function newTask(fields = {}) {
  const now = Date.now();
  return {
    id: uid('t'), title: '', desc: '', status: '', project: '', priority: 0, due: '', time: '',
    subtasks: [], links: [], order: 0, created: now, updated: now, doneAt: 0, source: 'manual',
    ...fields,
  };
}
export const newSubtask = (text, done = false) => ({ id: uid('s'), text: cleanText(text).slice(0, MAX_TITLE), done: !!done });
export const newProject = (name) => ({ id: uid('p'), name: cleanName(name), created: Date.now() });
export const newColumn = (name) => ({ id: uid('c'), name: cleanName(name) });

/** Название колонки или проекта: одна строка, без кавычек по краям, до 60 знаков. */
export function cleanName(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/^[\s«"“„']+|[\s»"”'.,!?;:]+$/g, '').trim().slice(0, 60);
}
/** Текст задачи или подзадачи: одна строка без лишних пробелов. */
export const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export const taskTitle = (t) => (t && cleanText(t.title)) || 'Без названия';

/** Подзадачи: { n — всего, d — выполнено }. */
export function progress(t) {
  const list = (t && t.subtasks) || [];
  return { n: list.length, d: list.filter((s) => s.done).length };
}

/** Пустой черновик: без названия, описания, подзадач и вложений. */
export const isBlank = (t) => !cleanText(t.title) && !String(t.desc || '').trim() && !(t.subtasks || []).length && !(t.links || []).length;

// ───────── поиск ─────────
const FILLER = new Set(('и или а но в во на по с со к ко у о об обо от до из за для про под при над без это эта этот эти ' +
  'мне мой моя мои все всё весь вся задача задачу задачи задач задаче задачей').split(' '));

/** Основы слов запроса: «отчёты по бэкенду» → ['отчет', 'бэкенд']. */
export function queryWords(q) {
  return (norm(q).match(/[\p{L}\d#+]+/gu) || []).filter((w) => !FILLER.has(w) && (w.length > 1 || /\d/.test(w))).map(stemWord);
}

/** Весь текст задачи для поиска (название, описание, подзадачи, названия вложений, проект). */
export function taskText(t, projectName = '') {
  return norm([t.title, t.desc, ...(t.subtasks || []).map((s) => s.text), ...(t.links || []).map((l) => l.title), projectName].join('\n'));
}

/** Подходит ли текст под основы слов (каждая основа встречается в тексте). */
export function matchWords(text, words) {
  if (!words.length) return true;
  const n = norm(text);
  return words.every((w) => n.includes(w));
}

/** Насколько задача похожа на названную в команде: доля слов запроса в названии (вес 1) и в
 *  остальном тексте (вес 0,4). 1 — все слова в названии. */
export function scoreTask(t, words, projectName = '') {
  if (!words.length) return 0;
  const title = norm(t.title);
  const rest = taskText(t, projectName);
  let s = 0;
  for (const w of words) {
    if (title.includes(w)) s += 1;
    else if (rest.includes(w)) s += 0.4;
  }
  return s / words.length;
}

// ───────── сортировки ─────────
const dueKey = (t) => (t.due ? `${t.due} ${normTime(t.time) || '99:99'}` : '9999-99-99');
export const SORTS = {
  due: { label: 'По сроку', fn: (a, b) => dueKey(a).localeCompare(dueKey(b)) || b.priority - a.priority || b.created - a.created },
  priority: { label: 'По приоритету', fn: (a, b) => b.priority - a.priority || dueKey(a).localeCompare(dueKey(b)) || b.created - a.created },
  new: { label: 'Сначала новые', fn: (a, b) => b.created - a.created },
  title: { label: 'По названию', fn: (a, b) => taskTitle(a).localeCompare(taskTitle(b), 'ru') },
};
/** Порядок карточек в колонке (как расставил пользователь). */
export const byOrder = (a, b) => (a.order - b.order) || (b.created - a.created);

/** Число для вставки между соседями (prev выше, next ниже; null — край колонки). */
export function orderBetween(prev, next) {
  if (prev == null && next == null) return 0;
  if (prev == null) return next - 1;
  if (next == null) return prev + 1;
  return (prev + next) / 2;
}

/** Просрочена ли невыполненная задача. */
export function isLate(t, done, now = new Date()) {
  if (done || !t.due) return false;
  const d = daysLeft(t.due, now);
  if (d < 0) return true;
  const tm = normTime(t.time);
  return d === 0 && !!tm && tm < `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export const tasksWord = (n) => `${n} ${plural(n, 'задача', 'задачи', 'задач')}`;
export const subtasksWord = (n) => `${n} ${plural(n, 'подзадача', 'подзадачи', 'подзадач')}`;
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (b === 1 && a !== 11) return one;
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return few;
  return many;
}
