/* OmniArchive · Статистика — занятия, проекты и отрезки времени; периоды, суммы, подписи.
 *
 * Отрезок (сессия): { id, activity (id занятия), project (id или ''), note, start, end (мс),
 *   source ('timer' | 'manual' | 'voice' | 'drag'), created, updated }.
 * Идущий таймер — отдельный документ { id, activity, project, note, start, source }: при остановке
 *   он становится отрезком с end = время остановки.
 * Занятие (навык): { id, name, color (1–8 — токен --chart-N), created, hidden? }.
 * Проект: { id, name, color, created }.
 * Время — локальное (без часовых поясов): день, неделя (с понедельника) и месяц считаются по часам
 * компьютера; отрезок через полночь делится между днями.
 */
import { plural } from '../../core/util.js';

// Своя грубая основа слова (как в Проводнике): модули других разделов импортируют разбор команд
// Статистики (isStatsCommand), поэтому обратного импорта из них здесь нет.
const ENDINGS = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ах', 'ях', 'ов', 'ев', 'ей', 'ой', 'ий', 'ый', 'ая', 'яя', 'ое', 'ее', 'ом', 'ем', 'ам', 'ям', 'ую', 'юю', 'а', 'я', 'ы', 'и', 'у', 'ю', 'е', 'о', 'ь'];
export function stemWord(w) {
  if (!/[а-я]/.test(w) || w.length <= 3) return w;
  for (const e of ENDINGS) if (w.endsWith(e) && w.length - e.length >= 3) return w.slice(0, -e.length);
  return w;
}

export const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
export const MAX_ENTRY = 7 * DAY;            // длиннее отрезок не бывает (забытый таймер — тоже)
export const COLORS = 8;

/** Название занятия или проекта: одна строка, без кавычек и точек по краям, до 60 знаков. */
export function cleanName(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/^[\s«"“„'.,:;—–-]+|[\s»"”'.,!?;:—–-]+$/g, '').trim().slice(0, 60);
}
export const cleanNote = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 300);

/** Цвет занятия: CSS-переменная категориальной палитры (порядок фиксирован, см. css/base.css). */
export const colorVar = (n) => `var(--chart-${(((n | 0) - 1 + COLORS * 10) % COLORS) + 1})`;

/** Занятия по умолчанию (первый запуск) — цвета по порядку палитры. */
export const DEFAULT_ACTIVITIES = () => {
  const now = Date.now();
  return ['Программирование', 'Учёба', 'Работа', 'Дизайн'].map((name, i) => ({ id: uid('a'), name, color: i + 1, created: now + i }));
};

export const newActivity = (name, color) => ({ id: uid('a'), name: cleanName(name), color, created: Date.now() });
export const newProject = (name, color) => ({ id: uid('p'), name: cleanName(name), color, created: Date.now() });
export function newEntry(fields = {}) {
  const now = Date.now();
  return { id: uid('e'), activity: '', project: '', note: '', start: now, end: now, source: 'manual', created: now, updated: now, ...fields };
}

/** Свободный цвет для нового занятия: реже всего занятый среди видимых, при равенстве — первый. */
export function freeColor(list) {
  const used = new Array(COLORS + 1).fill(0);
  for (const a of list) if (!a.hidden && a.color >= 1 && a.color <= COLORS) used[a.color]++;
  let best = 1;
  for (let c = 2; c <= COLORS; c++) if (used[c] < used[best]) best = c;
  return best;
}

/** Месяц отрезка — ключ файла: 'ГГГГ-ММ' (по началу). */
export const monthKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };

// ───────── даты ─────────
export const pad = (n) => String(n).padStart(2, '0');
export const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
/** День недели с понедельника: пн — 0 … вс — 6. */
export const wdOf = (d) => (d.getDay() + 6) % 7;
export const mondayOf = (d) => addDays(startOfDay(d), -wdOf(d));
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function fromDayKey(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}
export const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const dfDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const dfDayY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const dfWd = new Intl.DateTimeFormat('ru-RU', { weekday: 'long' });
const dfShort = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const dfMonth = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' });
const dfMonthShort = new Intl.DateTimeFormat('ru-RU', { month: 'short' });
const WD_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
export const weekdayShort = (d) => WD_SHORT[wdOf(d)];

/** «23 ноября», в другом году — «23 ноября 2025 г.». */
export const dayLabel = (d, now = new Date()) => (d.getFullYear() === now.getFullYear() ? dfDay : dfDayY).format(d);
export const shortDay = (d) => dfShort.format(d).replace('.', '');
export const monthLabel = (d) => cap(dfMonth.format(d).replace(/\s*г\.$/, ''));
export const monthShort = (d) => cap(dfMonthShort.format(d).replace('.', ''));

/** «Сегодня», «Вчера», «Понедельник, 17 ноября». */
export function dayTitle(d, now = new Date()) {
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  if (diff === -1) return 'Завтра';
  return `${cap(dfWd.format(d))}, ${dayLabel(d, now)}`;
}

// ───────── длительности ─────────
const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

/** «1 ч 25 мин», «45 мин», «30 с» (меньше минуты), «0 мин». */
export function fmtDur(ms, { seconds = false } = {}) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return seconds || s === 0 ? (s ? `${s} с` : '0 мин') : '< 1 мин';
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60), mm = m % 60;
  if (!h) return `${m} мин`;
  return mm ? `${h} ч ${mm} мин` : `${h} ч`;
}
/** Часы как число для осей: «1,5 ч», «12 ч». */
export const fmtHours = (ms) => `${nf1.format(ms / HOUR)} ч`;
/** Часы:минуты:секунды идущего таймера — «0:42:13», «12:03:00». */
export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
/** Длительность для поля ввода: «1:30». */
export const fmtHM = (ms) => { const m = Math.round(ms / MIN); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
/** «1:30», «90», «90 мин», «1,5 ч», «1 ч 20 мин», «2ч» → мс (null — не разобрать). */
export function parseDurInput(s) {
  const t = norm(s).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  let m = /^(\d{1,3}):([0-5]?\d)$/.exec(t);
  if (m) return (+m[1] * 60 + +m[2]) * MIN;
  m = /^(\d+(?:[.,]\d+)?)\s*(?:ч|час\p{L}*)\.?(?:\s*(\d{1,2})\s*(?:м|мин\p{L}*)\.?)?$/u.exec(t);
  if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * 60 + (m[2] ? +m[2] : 0)) * MIN;
  m = /^(\d{1,4})\s*(?:м|мин\p{L}*)?\.?$/u.exec(t);
  if (m) return +m[1] * MIN;
  return null;
}

export const sessionsWord = (n) => `${n} ${plural(n, 'сессия', 'сессии', 'сессий')}`;
export const daysWord = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

// ───────── периоды ─────────
export const PERIODS = [
  ['day', 'День'],
  ['week', 'Неделя'],
  ['month', 'Месяц'],
  ['all', 'Всё время'],
];

/**
 * Период вокруг даты anchor → { kind, from, to (мс, конец не входит), title, short, buckets, unit }.
 * buckets — столбцы графика: часы дня, дни недели и месяца, месяцы всего времени.
 * first — начало данных (для «всего времени»).
 */
export function periodRange(kind, anchor = new Date(), { first = null, now = new Date() } = {}) {
  const a = startOfDay(anchor);
  if (kind === 'day') {
    const from = a, to = addDays(a, 1);
    const buckets = [];
    for (let h = 0; h < 24; h++) buckets.push({ from: +new Date(a.getFullYear(), a.getMonth(), a.getDate(), h), to: +new Date(a.getFullYear(), a.getMonth(), a.getDate(), h + 1), label: String(h), tick: h % 3 === 0, title: `${pad(h)}:00–${pad(h + 1)}:00` });
    return { kind, from: +from, to: +to, title: dayTitle(a, now), short: sameDay(a, now) ? 'сегодня' : sameDay(a, addDays(startOfDay(now), -1)) ? 'вчера' : dayLabel(a, now), buckets, unit: 'hour', days: 1 };
  }
  if (kind === 'week') {
    const from = mondayOf(a), to = addDays(from, 7);
    const buckets = [];
    for (let i = 0; i < 7; i++) { const d = addDays(from, i); buckets.push({ from: +d, to: +addDays(d, 1), label: weekdayShort(d), tick: true, title: dayTitle(d, now), day: d }); }
    const cur = sameDay(from, mondayOf(now));
    const last = addDays(to, -1);
    const title = cur ? 'Эта неделя' : sameDay(from, addDays(mondayOf(now), -7)) ? 'Прошлая неделя'
      : `${from.getMonth() === last.getMonth() ? from.getDate() : shortDay(from)} – ${shortDay(last)}${from.getFullYear() !== now.getFullYear() ? ` ${from.getFullYear()}` : ''}`;
    return { kind, from: +from, to: +to, title, short: cur ? 'на этой неделе' : `за неделю ${shortDay(from)} – ${shortDay(last)}`, buckets, unit: 'day', days: 7 };
  }
  if (kind === 'month') {
    const from = new Date(a.getFullYear(), a.getMonth(), 1), to = addMonths(from, 1);
    const buckets = [];
    for (let d = from; d < to; d = addDays(d, 1)) buckets.push({ from: +d, to: +addDays(d, 1), label: String(d.getDate()), tick: d.getDate() === 1 || d.getDate() % 5 === 0, title: dayTitle(d, now), day: d });
    const cur = from.getFullYear() === now.getFullYear() && from.getMonth() === now.getMonth();
    return { kind, from: +from, to: +to, title: monthLabel(from), short: cur ? 'в этом месяце' : `за ${monthLabel(from).toLowerCase()}`, buckets, unit: 'day', days: buckets.length };
  }
  // всё время: столбцы по месяцам — от первого отрезка (не меньше 6 последних месяцев)
  const end = addMonths(startOfDay(now), 1);
  let from = addMonths(startOfDay(now), -5);
  if (first != null && first < +from) from = new Date(new Date(first).getFullYear(), new Date(first).getMonth(), 1);
  const buckets = [];
  for (let d = from; d < end; d = addMonths(d, 1)) buckets.push({ from: +d, to: +addMonths(d, 1), label: monthShort(d), tick: true, title: monthLabel(d), month: d });
  // длинную историю показываем последними 24 месяцами (суммы считаются за всё время)
  const shown = buckets.length > 24 ? buckets.slice(-24) : buckets;
  return { kind: 'all', from: first != null ? Math.min(first, +from) : +from, to: +addDays(startOfDay(now), 1), title: 'Всё время', short: 'за всё время', buckets: shown, unit: 'month', days: Math.max(1, Math.round((+addDays(startOfDay(now), 1) - +from) / DAY)) };
}

/** Соседний период: dir = -1 (раньше) или 1 (позже). */
export function shiftAnchor(kind, anchor, dir) {
  if (kind === 'day') return addDays(anchor, dir);
  if (kind === 'week') return addDays(anchor, 7 * dir);
  if (kind === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + dir, Math.min(anchor.getDate(), 28));
  return anchor;
}

// ───────── суммы ─────────
/** Пересечение отрезка с [from, to) в мс; идущий таймер (end = 0) — до now. */
export function overlap(e, from, to, now = Date.now()) {
  const a = Math.max(e.start, from);
  const b = Math.min(e.end || now, to);
  return b > a ? b - a : 0;
}

/** Сумма по ключу (key(e) → id) за [from, to): Map id → мс. */
export function totalsBy(entries, from, to, key, now = Date.now()) {
  const out = new Map();
  for (const e of entries) {
    const ms = overlap(e, from, to, now);
    if (!ms) continue;
    const k = key(e);
    out.set(k, (out.get(k) || 0) + ms);
  }
  return out;
}
export const sum = (entries, from, to, now = Date.now()) => entries.reduce((s, e) => s + overlap(e, from, to, now), 0);

/** Столбцы графика: [{ bucket, total, parts: Map id → мс }]. */
export function bucketize(entries, buckets, key, now = Date.now()) {
  const out = buckets.map((b) => ({ bucket: b, total: 0, parts: new Map() }));
  if (!buckets.length) return out;
  const lo = buckets[0].from, hi = buckets[buckets.length - 1].to;
  for (const e of entries) {
    if ((e.end || now) <= lo || e.start >= hi) continue;
    for (const o of out) {
      const ms = overlap(e, o.bucket.from, o.bucket.to, now);
      if (!ms) continue;
      o.total += ms;
      const k = key(e);
      o.parts.set(k, (o.parts.get(k) || 0) + ms);
    }
  }
  return out;
}

/** Дни подряд с записанным временем (от сегодня или вчера назад). */
export function streak(entries, now = new Date()) {
  const days = new Set();
  for (const e of entries) {
    const end = e.end || +now;
    if (end - e.start < MIN) continue;
    for (let d = startOfDay(new Date(e.start)); +d < end; d = addDays(d, 1)) days.add(dayKey(d));
  }
  let d = startOfDay(now);
  if (!days.has(dayKey(d))) d = addDays(d, -1);
  let n = 0;
  while (days.has(dayKey(d))) { n++; d = addDays(d, -1); }
  return n;
}

/** Время по часам суток (24 корзины) за [from, to). */
export function byHourOfDay(entries, from, to, now = Date.now()) {
  const out = new Array(24).fill(0);
  for (const e of entries) {
    let a = Math.max(e.start, from);
    const b = Math.min(e.end || now, to);
    while (a < b) {
      const d = new Date(a);
      const next = Math.min(b, +new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1));
      out[d.getHours()] += next - a;
      a = next;
    }
  }
  return out;
}

// ───────── поиск занятий и проектов по словам ─────────
const FILLER = new Set(('и или а но в во на по с со к ко у о об обо от до из за для про под при над без это эта этот эти ' +
  'мой моя мое мои моих мою свой свою своей мне меня я время времени таймер сессия сессию занятие занятия').split(' '));

/** Основы значимых слов: «работы над OmniArchive» → ['работ', 'omniarchive']. */
export function stems(s) {
  return (norm(s).match(/[\p{L}\d#+]+/gu) || []).filter((w) => !FILLER.has(w) && (w.length > 1 || /\d/.test(w))).map(stemWord);
}
/** Слова совпадают с точностью до окончания: «программировани» ~ «программирова». */
export function sameStem(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  let k = 0;
  while (k < n && a[k] === b[k]) k++;
  return k >= Math.max(4, n - 2);
}

/** Насколько название name подходит под слова phrase: { score 0…1, extra — слова фразы вне названия }. */
export function matchName(name, phraseStems) {
  const ns = stems(name);
  if (!ns.length || !phraseStems.length) return { score: 0, extra: phraseStems };
  const used = new Set();
  let hit = 0;
  for (const w of ns) {
    const i = phraseStems.findIndex((p, k) => !used.has(k) && sameStem(p, w));
    if (i >= 0) { used.add(i); hit++; }
  }
  const extra = phraseStems.filter((_, k) => !used.has(k));
  if (!hit) return { score: 0, extra, hit };
  // все слова названия во фразе: 1 — точно, меньше — во фразе есть лишние слова
  const score = hit === ns.length ? (extra.length ? 0.8 : 1) : (hit / ns.length) * 0.6;
  return { score, extra, hit };
}

/** Лучшее совпадение из списка { name }: { item, score, extra, close — второе почти такое же }. */
export function bestMatch(list, phrase) {
  const ps = stems(phrase);
  let best = null, second = null;
  for (const it of list) {
    const r = matchName(it.name, ps);
    if (!r.score) continue;
    const cand = { item: it, ...r };
    if (!best || r.score > best.score) { second = best; best = cand; } else if (!second || r.score > second.score) second = cand;
  }
  if (best) best.close = !!second && best.score - second.score < 0.1;
  return best;
}
