/* OmniArchive · Статистика — время из речи: «с 14 до 16», «2 часа», «полтора часа», «час назад»,
 * «в 14:30», «вчера», «в понедельник», «25 ноября», «на этой неделе», «в прошлом месяце».
 *
 * В отличие от сроков Планов (они смотрят вперёд), здесь даты смотрят назад: «в понедельник» —
 * ближайший прошедший понедельник, «25 ноября» — этого года (если уже прошло) или прошлого.
 * Каждый разбор возвращает и span — кусок текста, который он занял (его вырезают из названия).
 */
import { startOfDay, addDays, mondayOf, wdOf, addMonths, pad, HOUR, MIN, DAY } from './model.js';

const L = '[\\p{L}\\d]';
const NB = `(?<!${L})`;               // начало слова (\b в JS не работает с кириллицей)
const NE = `(?!${L})`;                // конец слова
const rx = (src) => new RegExp(src, 'iu');
const lower = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

const NUM_WORDS = {
  ноль: 0, один: 1, одна: 1, одну: 1, одного: 1, полтора: 1.5, полторы: 1.5, полутора: 1.5, пару: 2, пара: 2, два: 2, две: 2, двух: 2,
  три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7, восемь: 8, восьми: 8,
  девять: 9, девяти: 9, десять: 10, десяти: 10, одиннадцать: 11, двенадцать: 12, пятнадцать: 15, двадцать: 20,
  тридцать: 30, сорок: 40, пятьдесят: 50, несколько: 3,
};
const NUM = `(\\d+(?:[.,]\\d+)?|${Object.keys(NUM_WORDS).sort((a, b) => b.length - a.length).join('|')})`;
const num = (s) => { const t = lower(s); return t in NUM_WORDS ? NUM_WORDS[t] : parseFloat(t.replace(',', '.')); };

// ───────── длительность ─────────
/**
 * «2 часа», «полтора часа», «час», «полчаса», «45 минут», «1 час 30 минут», «2,5 ч», «три с половиной
 * часа», «минут 20» → { ms, span } | null.
 */
export function parseDuration(text) {
  const t = lower(text);
  let m;
  // «1 час 30 минут», «2 ч 15 мин»
  m = rx(`${NB}${NUM}\\s*(?:час(?:а|ов)?|ч\\.?)(?:\\s+(?:и\\s+)?(\\d{1,2}|${Object.keys(NUM_WORDS).join('|')})\\s*(?:минут\\p{L}*|мин\\.?))${NE}`).exec(t);
  if (m) return { ms: Math.round((num(m[1]) * 60 + num(m[2])) * MIN), span: [m.index, m.index + m[0].length] };
  // «три с половиной часа»
  m = rx(`${NB}${NUM}\\s+с\\s+половиной\\s+час(?:а|ов)?${NE}`).exec(t);
  if (m) return { ms: Math.round((num(m[1]) + 0.5) * HOUR), span: [m.index, m.index + m[0].length] };
  // «полчаса», «пол часа»
  m = rx(`${NB}пол\\s*часа${NE}`).exec(t);
  if (m) return { ms: 30 * MIN, span: [m.index, m.index + m[0].length] };
  // «2 часа», «полтора часа», «2,5 ч»
  m = rx(`${NB}${NUM}\\s*(?:час(?:а|ов)?|ч\\.?)${NE}`).exec(t);
  if (m) return { ms: Math.round(num(m[1]) * HOUR), span: [m.index, m.index + m[0].length] };
  // «45 минут», «минут 20»
  m = rx(`${NB}${NUM}\\s*(?:минут\\p{L}*|мин\\.?)${NE}`).exec(t) || rx(`${NB}минут\\p{L}*\\s+(\\d{1,3})${NE}`).exec(t);
  if (m) return { ms: Math.round(num(m[1]) * MIN), span: [m.index, m.index + m[0].length] };
  // «час» без числа
  m = rx(`${NB}(?:целый\\s+|ровно\\s+)?час${NE}(?!\\s*(?:дня|ночи))`).exec(t);
  if (m && !/(?:в|до|с|к)\s+$/.test(t.slice(0, m.index))) return { ms: HOUR, span: [m.index, m.index + m[0].length] };
  return null;
}

// ───────── время суток ─────────
/** Часы и минуты с уточнением «утра/дня/вечера/ночи»: → { h, m } | null. */
function hm(h, mi, part) {
  h = +h; mi = mi == null || mi === '' ? 0 : +mi;
  if (!(h >= 0 && h <= 24 && mi >= 0 && mi <= 59)) return null;
  if (part) {
    if (/^(?:дня|вечера)$/.test(part) && h < 12) h += 12;
    else if (/^(?:ночи|утра)$/.test(part) && h === 12) h = 0;
  }
  if (h === 24) h = 0;
  return { h, m: mi };
}
const T = `(\\d{1,2})(?:[:.](\\d{2})|\\s+(\\d{2})(?=\\s|$))?(?:\\s*(?:час(?:а|ов|у)?|ч\\.?))?(?:\\s+(утра|дня|вечера|ночи))?`;
const T_WORD = `(час|полдень|полдня|полночь|полуночи)`;
const wordTime = (w) => (w === 'час' ? { h: 13, m: 0 } : w === 'полдень' || w === 'полдня' ? { h: 12, m: 0 } : { h: 0, m: 0 });

/**
 * Промежуток: «с 14 до 16», «с 14:30 до 16:00», «с 9 утра до часу дня», «с 22 до 1 ночи», «14:00–16:00»,
 * «от 10 до 12» → { from: { h, m }, to: { h, m }, span } | null. Если конец раньше начала — он на
 * следующий день (это решает вызывающий).
 */
export function parseRange(text) {
  const t = lower(text);
  let m = rx(`${NB}(?:с|со|от)\\s+(?:${T}|${T_WORD})\\s+(?:до|по)\\s+(?:${T}|(часу|часа|полудня|полуночи|обеда))(?:\\s+(дня|ночи))?${NE}`).exec(t);
  if (m) {
    let from = m[1] != null ? hm(m[1], m[2] || m[3], m[4]) : wordTime(m[5]);
    let to = m[6] != null ? hm(m[6], m[7] || m[8], m[9]) : (m[10] === 'полуночи' ? { h: 0, m: 0 } : m[10] === 'полудня' || m[10] === 'обеда' ? { h: 12, m: 0 } : { h: 13, m: 0 });
    if (m[10] && /^час/.test(m[10]) && m[11] === 'ночи') to = { h: 1, m: 0 };
    if (!from || !to) return null;
    if (m[1] != null && !m[4]) {
      // начало без «утра/дня»: «с 8 до 10 вечера» — тоже вечер; «с 2 до 5» — день (ночью так не говорят)
      const toPm = m[9] === 'дня' || m[9] === 'вечера' || m[11] === 'дня';
      if (toPm && from.h < 12 && from.h + 12 < to.h) from = { h: from.h + 12, m: from.m };
      else if (!m[9] && !m[11] && m[10] == null && from.h >= 1 && from.h <= 5 && to.h > from.h && to.h <= 11) {
        from = { h: from.h + 12, m: from.m };
        to = { h: to.h + 12, m: to.m };
      }
    }
    return { from, to, span: [m.index, m.index + m[0].length] };
  }
  m = /(?<![\d:])(\d{1,2})[:.](\d{2})\s*(?:[-–—]|до)\s*(\d{1,2})[:.](\d{2})(?![\d:])/u.exec(t);
  if (m) {
    const from = hm(m[1], m[2]), to = hm(m[3], m[4]);
    if (from && to) return { from, to, span: [m.index, m.index + m[0].length] };
  }
  return null;
}

/** «в 14:30», «с 9 утра», «в 14», «к 10» → { h, m, span } | null. prep — допустимые предлоги. */
export function parseClock(text, prep = 'в|во|с|со|около|к|от') {
  const t = lower(text);
  let m = rx(`${NB}(?:${prep})\\s+${T}${NE}`).exec(t);
  if (m) {
    // «в 2 часа» без минут и уточнения — это длительность только после «на» (не здесь)
    const v = hm(m[1], m[2] || m[3], m[4]);
    if (v && (m[2] || m[3] || m[4] || /час|ч\.?/.test(m[0]) || +m[1] <= 24)) return { ...v, span: [m.index, m.index + m[0].length] };
  }
  m = /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/u.exec(t);
  if (m) {
    const v = hm(m[1], m[2]);
    if (v) return { ...v, span: [m.index, m.index + m[0].length] };
  }
  return null;
}

/** «час назад», «20 минут назад», «полчаса назад», «минут 15 назад» → { ms — сколько назад, span } | null. */
export function parseAgo(text) {
  const t = lower(text);
  for (const m of t.matchAll(/(?<![\p{L}\d])назад(?![\p{L}\d])/gu)) {
    const from = Math.max(0, m.index - 40);
    const win = t.slice(from, m.index);
    const d = parseDuration(win);
    // длительность должна стоять прямо перед «назад»
    if (!d || win.slice(d.span[1]).trim()) continue;
    let a = from + d.span[0];
    const lead = /(?:где-?то|примерно|около|приблизительно)\s+$/u.exec(t.slice(0, a));
    if (lead) a -= lead[0].length;
    return { ms: d.ms, span: [a, m.index + m[0].length] };
  }
  return null;
}

/** Момент «часы:минуты» дня day; будущее для «только что» — вчера (если allowPastDay). */
export function atTime(v, day = new Date(), { past = true, now = Date.now() } = {}) {
  const d = startOfDay(day);
  let at = +new Date(d.getFullYear(), d.getMonth(), d.getDate(), v.h, v.m);
  if (past && at > now + 5 * MIN && Math.abs(+d - +startOfDay(new Date(now))) < 1) at -= DAY;
  return at;
}

// ───────── день ─────────
const MONTH = '(январ[ьяе]|янв|феврал[ьяе]|февр?|март[ае]?|мар|апрел[ьяе]|апр|ма[йяе]|июн[ьяе]?|июл[ьяе]?|август[ае]?|авг|сентябр[ьяе]|сент?|октябр[ьяе]|окт|ноябр[ьяе]|нояб?|декабр[ьяе]|дек)\\.?';
const monthIndex = (w) => ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'].findIndex((p) => w.startsWith(p));
const WEEKDAY = '(понедельник\\p{L}*|вторник\\p{L}*|сред[аыуе]|четверг\\p{L}*|пятниц[аыуе]|суббот[аыуе]|воскресень[еяю])';
const wdIndex = (w) => ['пон', 'вто', 'сре', 'чет', 'пят', 'суб', 'вос'].findIndex((p) => w.startsWith(p));

/** Прошедший день: «сегодня», «вчера», «позавчера», «3 дня назад», «в понедельник», «в прошлую
 *  пятницу», «25 ноября», «25.11» → { date, span } | null. */
export function parseDay(text, now = new Date()) {
  const t = lower(text);
  const today = startOfDay(now);
  let m = rx(`${NB}(?:на\\s+|за\\s+)?(позавчера|вчера|сегодня)(?:шн\\p{L}*)?(?:\\s+(?:утром|днем|вечером|ночью))?${NE}`).exec(t);
  if (m) return { date: addDays(today, m[1] === 'сегодня' ? 0 : m[1] === 'вчера' ? -1 : -2), span: [m.index, m.index + m[0].length] };
  m = rx(`${NB}(\\d{1,2}|${Object.keys(NUM_WORDS).join('|')})\\s+(?:дн(?:я|ей)|день|суток)\\s+назад${NE}`).exec(t);
  if (m) return { date: addDays(today, -Math.round(num(m[1]))), span: [m.index, m.index + m[0].length] };
  m = rx(`${NB}(?:(?:в|во)\\s+)?(?:(прошл\\p{L}*|позапрошл\\p{L}*|эт(?:от|у|о)|минувш\\p{L}*)\\s+)?${WEEKDAY}${NE}`).exec(t);
  if (m) {
    const wd = wdIndex(m[2]);
    const cur = wdOf(today);
    let d;
    if (m[1] && /^поза/.test(m[1])) d = addDays(mondayOf(today), wd - 14);
    else if (m[1] && /^(?:прош|мину)/.test(m[1])) d = addDays(mondayOf(today), wd - 7);
    else d = addDays(today, -(((cur - wd + 7) % 7) || 7));     // «в понедельник» в понедельник — прошлый
    return { date: d, span: [m.index, m.index + m[0].length] };
  }
  m = rx(`(?<!\\d)(\\d{1,2})(?:-?(?:го|е))?\\s+${MONTH}${NE}(?:\\s+(\\d{4})(?:\\s*(?:года|г\\.?))?)?`).exec(t);
  if (m) {
    const mo = monthIndex(m[2]);
    if (mo >= 0) {
      let d = new Date(m[3] ? +m[3] : today.getFullYear(), mo, +m[1]);
      if (!m[3] && d > today) d = new Date(today.getFullYear() - 1, mo, +m[1]);
      if (d.getMonth() === mo) return { date: d, span: [m.index, m.index + m[0].length] };
    }
  }
  m = /(?<![\d.:/])(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?(?![\d:]|[./]\d)/u.exec(t);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : today.getFullYear();
    let d = new Date(y, +m[2] - 1, +m[1]);
    if (!m[3] && d > today) d = new Date(y - 1, +m[2] - 1, +m[1]);
    if (d.getMonth() === +m[2] - 1) return { date: d, span: [m.index, m.index + m[0].length] };
  }
  m = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(t);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getMonth() === +m[2] - 1) return { date: d, span: [m.index, m.index + m[0].length] };
  }
  return null;
}

// ───────── период для отчёта ─────────
const MONTHS_FULL = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const MONTHS_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];

/**
 * Период вопроса: «сегодня», «вчера», «на этой неделе», «за неделю», «на прошлой неделе», «в этом месяце»,
 * «в прошлом месяце», «в ноябре», «за последние 7 дней», «в этом году», «за всё время», «всего», «в
 * понедельник», «25 ноября» → { kind: 'day' | 'week' | 'month' | 'all' | 'range', anchor, from, to, label, span }.
 * null — период не назван.
 */
export function parsePeriod(text, now = new Date()) {
  const t = lower(text);
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const span = (m) => [m.index, m.index + m[0].length];
  let m;
  m = rx(`${NB}(?:за\\s+)?(?:последн\\p{L}*\\s+)(\\d{1,3}|${Object.keys(NUM_WORDS).join('|')})?\\s*(дн(?:я|ей)|день|недел\\p{L}*|месяц\\p{L}*)${NE}`).exec(t);
  if (m) {
    const n = m[1] ? Math.round(num(m[1])) : 1;
    const days = /^недел/.test(m[2]) ? 7 * n : /^месяц/.test(m[2]) ? 30 * n : n;
    return { kind: 'range', anchor: today, from: +addDays(today, 1 - days), to: +tomorrow, label: `за последние ${days} ${days % 10 === 1 && days % 100 !== 11 ? 'день' : days % 10 >= 2 && days % 10 <= 4 && (days % 100 < 12 || days % 100 > 14) ? 'дня' : 'дней'}`, span: span(m) };
  }
  m = rx(`${NB}(?:на|за|в)\\s+(прошл\\p{L}*|позапрошл\\p{L}*|эт(?:ой|у|от)|текущ\\p{L}*|сю)?\\s*недел\\p{L}*${NE}|${NB}(?:эта|прошлая)\\s+недел[яи]${NE}`).exec(t);
  if (m) {
    const back = /поза/.test(m[0]) ? 2 : /прошл/.test(m[0]) ? 1 : 0;
    const a = addDays(mondayOf(today), -7 * back);
    return { kind: 'week', anchor: a, from: +a, to: +addDays(a, 7), label: back === 0 ? 'на этой неделе' : back === 1 ? 'на прошлой неделе' : 'на позапрошлой неделе', span: span(m) };
  }
  m = rx(`${NB}(?:в|за|на)\\s+(прошл\\p{L}*|эт\\p{L}*|текущ\\p{L}*)?\\s*месяц\\p{L}*${NE}|${NB}(?:этот|прошлый)\\s+месяц${NE}`).exec(t);
  if (m) {
    const back = /прошл/.test(m[0]) ? 1 : 0;
    const a = addMonths(today, -back);
    return { kind: 'month', anchor: a, from: +a, to: +addMonths(a, 1), label: back ? 'в прошлом месяце' : 'в этом месяце', span: span(m) };
  }
  m = rx(`${NB}(?:в|за)\\s+(январ\\p{L}*|феврал\\p{L}*|март\\p{L}*|апрел\\p{L}*|ма[ейя]|июн\\p{L}*|июл\\p{L}*|август\\p{L}*|сентябр\\p{L}*|октябр\\p{L}*|ноябр\\p{L}*|декабр\\p{L}*)(?:\\s+(\\d{4}))?${NE}`).exec(t);
  if (m) {
    const mo = MONTHS_FULL.findIndex((p) => m[1].startsWith(p));
    let y = m[2] ? +m[2] : today.getFullYear();
    if (!m[2] && new Date(y, mo, 1) > today) y--;
    const a = new Date(y, mo, 1);
    // «за октябрь» → «в октябре»
    return { kind: 'month', anchor: a, from: +a, to: +addMonths(a, 1), label: `в ${MONTHS_IN[mo]}${m[2] ? ` ${m[2]} года` : ''}`, span: span(m) };
  }
  m = rx(`${NB}(?:в|за)\\s+(?:этом|этот|текущем)\\s+год\\p{L}*${NE}|${NB}за\\s+год${NE}`).exec(t);
  if (m) {
    const a = new Date(today.getFullYear(), 0, 1);
    return { kind: 'range', anchor: a, from: +a, to: +tomorrow, label: `в ${today.getFullYear()} году`, span: span(m) };
  }
  m = rx(`${NB}(?:за\\s+)?(?:вс[её]\\s+время|всю\\s+историю|все\\s+время)${NE}|${NB}(?:всего|вообще|в\\s+сумме|в\\s+целом|когда-либо)${NE}`).exec(t);
  if (m) return { kind: 'all', anchor: today, from: 0, to: +tomorrow, label: 'за всё время', span: span(m) };
  const d = parseDay(text, now);
  if (d) return { kind: 'day', anchor: d.date, from: +d.date, to: +addDays(d.date, 1), label: dayPhrase(d.date, now), span: d.span };
  return null;
}

const WD_ACC = ['в понедельник', 'во вторник', 'в среду', 'в четверг', 'в пятницу', 'в субботу', 'в воскресенье'];
const dfDayMonth = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
/** «сегодня», «вчера», «в понедельник» (на этой неделе), «17 ноября». */
export function dayPhrase(date, now = new Date()) {
  const diff = Math.round((+startOfDay(now) - +startOfDay(date)) / DAY);
  if (diff === 0) return 'сегодня';
  if (diff === 1) return 'вчера';
  if (diff === 2) return 'позавчера';
  if (diff > 2 && diff < 7) return WD_ACC[wdOf(date)];
  return dfDayMonth.format(date);
}

/** «14:05» для подписи момента. */
export const clockLabel = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
