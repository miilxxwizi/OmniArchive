/* OmniArchive · Планы и задачи — сроки: разбор дат из речи («до пятницы», «завтра в 15:00»,
 * «25 ноября», «через неделю», «до конца месяца») и подписи для карточек («Сегодня», «Пятница»,
 * «27 нояб.»). Срок хранится строкой 'ГГГГ-ММ-ДД', время — отдельно 'ЧЧ:ММ' (без часовых поясов).
 */

export const pad = (n) => String(n).padStart(2, '0');
export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function fromIso(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}
export const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayNum = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
/** Дней от сегодня до срока: 0 — сегодня, отрицательное — просрочено; null — срока нет. */
export function daysLeft(due, now = new Date()) {
  const d = fromIso(due);
  return d ? dayNum(d) - dayNum(now) : null;
}
/** День недели с понедельника: пн — 0 … вс — 6. */
const wdOf = (d) => (d.getDay() + 6) % 7;
const mondayOf = (d) => addDays(startOfDay(d), -wdOf(d));
export const validTime = (s) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
export const normTime = (s) => (validTime(s) ? s.replace(/^(\d):/, '0$1:') : '');

// ───────── подписи ─────────
const WD_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const dfShort = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const dfShortY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const dfLong = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Короткая дата: «27 нояб.», в другом году — «27 нояб. 2027 г.». */
export function shortDay(d, now = new Date()) {
  return (d.getFullYear() === now.getFullYear() ? dfShort : dfShortY).format(d);
}

/** Подпись срока → { text, tone: 'late' | 'today' | 'soon' | '', title, days } или null без срока. */
export function dueInfo(due, time = '', { done = false, now = new Date() } = {}) {
  const d = fromIso(due);
  if (!d) return null;
  const days = dayNum(d) - dayNum(now);
  let text;
  if (days === 0) text = 'Сегодня';
  else if (days === 1) text = 'Завтра';
  else if (days === -1) text = 'Вчера';
  else if (days > 1 && days < 7) text = cap(WD_FULL[wdOf(d)]);
  else text = shortDay(d, now);
  const t = normTime(time);
  if (t) text += `, ${t}`;
  const late = !done && (days < 0 || (days === 0 && t && t < `${pad(now.getHours())}:${pad(now.getMinutes())}`));
  const tone = done ? '' : late ? 'late' : days === 0 ? 'today' : days <= 2 ? 'soon' : '';
  let title = `Срок: ${dfLong.format(d).replace(/\s*г\.$/, '')}${t ? `, ${t}` : ''}`;
  if (late && days < 0) title += ` — просрочено на ${-days} ${dayWord(-days)}`;
  else if (late) title += ' — время прошло';
  return { text, tone, title, days };
}

export function dayWord(n) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (b === 1 && a !== 11) return 'день';
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return 'дня';
  return 'дней';
}

/** Группа списка по сроку. */
export function dueBucket(due, now = new Date()) {
  const days = daysLeft(due, now);
  if (days == null) return 'none';
  if (days < 0) return 'late';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 7) return 'week';
  return 'later';
}
export const BUCKETS = [
  ['late', 'Просрочено'], ['today', 'Сегодня'], ['tomorrow', 'Завтра'], ['week', 'Ближайшие 7 дней'], ['later', 'Позже'], ['none', 'Без срока'],
];

/** Быстрые сроки для меню: сегодня, завтра, ближайшая пятница (или понедельник), через неделю. */
export function quickDues(now = new Date()) {
  const t = startOfDay(now);
  const wd = wdOf(t);
  const fri = wd < 4 ? addDays(t, 4 - wd) : addDays(t, 7 - wd);     // пт этой недели или пн следующей
  return [
    { label: 'Сегодня', date: iso(t), sub: dfShort.format(t) },
    { label: 'Завтра', date: iso(addDays(t, 1)), sub: dfShort.format(addDays(t, 1)) },
    { label: wd < 4 ? 'В пятницу' : 'В понедельник', date: iso(fri), sub: dfShort.format(fri) },
    { label: 'Через неделю', date: iso(addDays(t, 7)), sub: dfShort.format(addDays(t, 7)) },
  ];
}

// ───────── разбор из речи ─────────
const L = '[\\p{L}\\d]';
const NB = `(?<!${L})`;              // начало слова (\b в JS не работает с кириллицей)
const NE = `(?!${L})`;               // конец слова
const MONTH = '(январ[ьяе]|янв|феврал[ьяе]|февр?|март[ае]?|мар|апрел[ьяе]|апр|ма[йяе]|июн[ьяе]?|июл[ьяе]?|август[ае]?|авг|сентябр[ьяе]|сент?|октябр[ьяе]|окт|ноябр[ьяе]|нояб?|декабр[ьяе]|дек)\\.?';
const monthIndex = (w) => ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'].findIndex((p) => w.startsWith(p));
const WEEKDAY = '(понедельник\\p{L}*|вторник\\p{L}*|сред[аыуе]|четверг\\p{L}*|пятниц[аыуе]|суббот[аыуе]|воскресень[еяю])';
const WD_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const wdIndex = (w) => ['пон', 'вто', 'сре', 'чет', 'пят', 'суб', 'вос'].findIndex((p) => w.startsWith(p));
const NUMS = { один: 1, одну: 1, одного: 1, пару: 2, два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, несколько: 3, пол: 0.5 };
const re = (src) => new RegExp(src, 'giu');

/** Срок в тексте → { date: 'ГГГГ-ММ-ДД', time: 'ЧЧ:ММ' | '', spans: [[начало, конец]…] } или null.
 *  spans — куски текста, которые занимает срок (их убирают из названия задачи). */
export function parseDue(text, now = new Date()) {
  const src = String(text || '');
  const t = src.toLowerCase().replace(/ё/g, 'е');
  const today = startOfDay(now);
  const spans = [];
  let date = null, time = '', dateAt = -1;

  const taken = (a, b) => spans.some(([x, y]) => a < y && b > x);
  const add = (a, b) => { if (!taken(a, b)) spans.push([a, b]); };
  const setDate = (d, a, b) => {
    if (date || !d || taken(a, b)) return false;
    // предлог перед датой («к 1 декабря», «не позднее 30.11») — тоже часть срока
    const pre = /(?:^|\s)((?:до|к|ко|на|по|в|во|не позднее|не позже)\s+)$/u.exec(t.slice(0, a));
    if (pre && !taken(a - pre[1].length, a)) a -= pre[1].length;
    date = d;
    dateAt = a;
    add(a, b);
    return true;
  };
  /** Дата или null, если такого числа в месяце нет (31 ноября). Месяц может выходить за год:
   *  «через 2 месяца» в ноябре — январь следующего года. */
  const future = (y, m, d) => {
    const first = new Date(y, m, 1);
    const x = new Date(first.getFullYear(), first.getMonth(), d);
    return x.getMonth() === first.getMonth() ? x : null;
  };
  const yearless = (m, d) => {
    let x = future(today.getFullYear(), m, d);
    if (x && dayNum(x) < dayNum(today) - 1) x = future(today.getFullYear() + 1, m, d);
    return x;
  };

  // ── время ──
  let m;
  for (m of t.matchAll(re(`${NB}(?:(?:в|к|до|около|на|с)\\s+)?(\\d{1,2}):(\\d{2})(?![\\d:])`))) {
    if (time) break;
    const h = +m[1], mi = +m[2];
    if (h <= 23 && mi <= 59) { time = `${pad(h)}:${pad(mi)}`; add(m.index, m.index + m[0].length); }
  }
  if (!time) {
    for (m of t.matchAll(re(`${NB}(?:в|к|до|около)\\s+(\\d{1,2})(?:[.:](\\d{2}))?(?:\\s*(?:час(?:а|ов|у)?|ч\\.?))?\\s+(утра|дня|вечера|ночи)${NE}`))) {
      let h = +m[1];
      const mi = m[2] ? +m[2] : 0;
      if (h > 12 || mi > 59) continue;
      if (m[3] === 'дня' && h < 12) h += 12;
      else if (m[3] === 'вечера' && h < 12) h += 12;
      else if (m[3] === 'ночи' && h === 12) h = 0;
      else if (m[3] === 'утра' && h === 12) h = 0;
      time = `${pad(h)}:${pad(mi)}`;
      add(m.index, m.index + m[0].length);
      break;
    }
  }
  if (!time) {
    m = re(`${NB}(?:в|к|до|около)\\s+(\\d{1,2})\\s*(?:час(?:а|ов|у)?|ч\\.)${NE}`).exec(t);
    if (m && +m[1] <= 23) { time = `${pad(+m[1])}:00`; add(m.index, m.index + m[0].length); }
  }
  if (!time) {
    m = re(`${NB}(?:в\\s+полдень|к\\s+полудню|до\\s+полудня)${NE}`).exec(t);
    if (m) { time = '12:00'; add(m.index, m.index + m[0].length); }
  }
  if (!time) {
    // «в 15.30» — время, если это не дата («к 10.12» — дата)
    m = re(`${NB}(?:в|около)\\s+(\\d{1,2})\\.(\\d{2})(?![\\d.])`).exec(t);
    if (m && +m[1] <= 23 && +m[2] <= 59 && (+m[2] > 12 || +m[1] > 31 || +m[1] >= 7)) {
      time = `${pad(+m[1])}:${pad(+m[2])}`;
      add(m.index, m.index + m[0].length);
    }
  }

  // ── даты числами ──
  m = re(`(?<!\\d)(\\d{4})-(\\d{1,2})-(\\d{1,2})(?!\\d)`).exec(t);
  if (m) setDate(future(+m[1], +m[2] - 1, +m[3]), m.index, m.index + m[0].length);
  for (m of t.matchAll(re(`(?<![\\d.:/])(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{4}|\\d{2}))?(?![\\d:]|[./]\\d)`))) {
    if (date) break;
    const d = +m[1], mo = +m[2];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    if (taken(m.index, m.index + m[0].length)) continue;
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null;
    setDate(y ? future(y, mo - 1, d) : yearless(mo - 1, d), m.index, m.index + m[0].length);
  }
  // ── «25 ноября», «к 1-му декабря 2026 г.» ──
  if (!date) {
    m = re(`(?<!\\d)(\\d{1,2})(?:-?(?:го|е|ое|му))?\\s+${MONTH}${NE}(?:\\s+(\\d{4})(?:\\s*(?:года|г\\.?))?)?`).exec(t);
    if (m) {
      const mo = monthIndex(m[2]);
      if (mo >= 0) setDate(m[3] ? future(+m[3], mo, +m[1]) : yearless(mo, +m[1]), m.index, m.index + m[0].length);
    }
  }
  // ── «к 25-му», «до 25 числа» ──
  if (!date) {
    m = re(`(?<!\\d)(\\d{1,2})(?:-?(?:го|му)(?:\\s+числ[ау])?|\\s+числ[ау])${NE}`).exec(t);
    if (m && +m[1] >= 1 && +m[1] <= 31) {
      let x = future(today.getFullYear(), today.getMonth(), +m[1]);
      if (!x || dayNum(x) < dayNum(today)) x = future(today.getFullYear(), today.getMonth() + 1, +m[1]);
      setDate(x, m.index, m.index + m[0].length);
    }
  }
  // ── слова ──
  if (!date) {
    m = re(`${NB}(?:(?:до|к|на)\\s+)?послезавтр\\p{L}*${NE}`).exec(t);
    if (m) setDate(addDays(today, 2), m.index, m.index + m[0].length);
  }
  if (!date) {
    // «вчера», «позавчера» — срок уже прошёл (задача сразу просрочена)
    m = re(`${NB}(?:поза)?вчера(?:шн\\p{L}*)?${NE}`).exec(t);
    if (m) setDate(addDays(today, /^поза/.test(m[0]) ? -2 : -1), m.index, m.index + m[0].length);
  }
  if (!date) {
    m = re(`${NB}(?:(?:до|к|на)\\s+)?(?:завтра|завтрашн\\p{L}*)(?:\\s+(?:утр\\p{L}*|вечер\\p{L}*|дн\\p{L}*))?${NE}`).exec(t);
    if (m) setDate(addDays(today, 1), m.index, m.index + m[0].length);
  }
  if (!date) {
    m = re(`${NB}(?:(?:до|к|на)\\s+)?(?:сегодня|сегодняшн\\p{L}*)(?:\\s+(?:утр\\p{L}*|вечер\\p{L}*|дн\\p{L}*))?${NE}|${NB}к\\s+вечеру${NE}`).exec(t);
    if (m) setDate(today, m.index, m.index + m[0].length);
  }
  if (!date) {
    m = re(`${NB}через\\s+(?:(\\d{1,3})\\s*|(пару|несколько|один|одну|одного|два|две|двух|три|трех|четыре|пять|шесть|семь|восемь|девять|десять|пол)\\s*)?(дн(?:я|ей)|день|сутки|суток|недел\\p{L}*|месяц\\p{L}*|мес\\.?|год(?:а)?|лет|час(?:а|ов)?|минут\\p{L}*)${NE}`).exec(t);
    if (m) {
      const n = m[1] ? +m[1] : m[2] ? NUMS[m[2]] : 1;
      const u = m[3];
      let d = null;
      if (/^(дн|ден|сут)/.test(u)) d = addDays(today, Math.max(1, Math.round(n)));
      else if (/^недел/.test(u)) d = addDays(today, Math.round(n * 7));
      else if (/^мес/.test(u)) d = n === 0.5 ? addDays(today, 15) : future(today.getFullYear(), today.getMonth() + Math.round(n), Math.min(today.getDate(), 28)) || addDays(today, 30 * n);
      else if (/^(год|лет)/.test(u)) d = new Date(today.getFullYear() + Math.max(1, Math.round(n)), today.getMonth(), today.getDate());
      else {
        // «через 2 часа» — сегодня (или завтра) ко времени
        const at = new Date(now.getTime() + (/^час/.test(u) ? n * 3600e3 : n * 60e3));
        if (!time) time = `${pad(at.getHours())}:${pad(Math.floor(at.getMinutes() / 5) * 5)}`;
        d = startOfDay(at);
      }
      setDate(d, m.index, m.index + m[0].length);
    }
  }
  if (!date) {
    // концы периодов
    const P = [
      [`${NB}(?:до|к)\\s+конц[уа]\\s+(?:этой\\s+)?рабочей\\s+недели${NE}|${NB}в\\s+конце\\s+(?:этой\\s+)?рабочей\\s+недели${NE}`, () => { const f = addDays(mondayOf(today), 4); return dayNum(f) < dayNum(today) ? addDays(f, 7) : f; }],
      [`${NB}(?:до|к)\\s+конц[уа]\\s+следующей\\s+недели${NE}|${NB}в\\s+конце\\s+следующей\\s+недели${NE}`, () => addDays(mondayOf(today), 13)],
      [`${NB}(?:до|к)\\s+конц[уа]\\s+(?:этой\\s+)?недели${NE}|${NB}в\\s+конце\\s+(?:этой\\s+)?недели${NE}`, () => addDays(mondayOf(today), 6)],
      [`${NB}(?:в\\s+начале\\s+)?(?:на\\s+)?(?:следующей|будущей)\\s+недел[еи]${NE}`, () => addDays(mondayOf(today), 7)],
      [`${NB}на\\s+(?:этой\\s+)?неделе${NE}`, () => { const f = addDays(mondayOf(today), 4); return dayNum(f) < dayNum(today) ? addDays(mondayOf(today), 6) : f; }],
      [`${NB}(?:до|к)\\s+конц[уа]\\s+(?:этого\\s+)?месяца${NE}|${NB}в\\s+конце\\s+(?:этого\\s+)?месяца${NE}`, () => new Date(today.getFullYear(), today.getMonth() + 1, 0)],
      [`${NB}(?:в\\s+(?:начале\\s+)?следующе(?:м|го)|в\\s+будущем)\\s+месяц[еа]${NE}`, () => new Date(today.getFullYear(), today.getMonth() + 1, 1)],
      [`${NB}(?:до|к)\\s+конц[уа]\\s+(?:этого\\s+)?года${NE}|${NB}в\\s+конце\\s+(?:этого\\s+)?года${NE}`, () => new Date(today.getFullYear(), 11, 31)],
      [`${NB}(?:к|на|до)\\s+выходны\\p{L}*${NE}`, () => addDays(today, (5 - wdOf(today) + 7) % 7)],
    ];
    for (const [rx, fn] of P) {
      m = re(rx).exec(t);
      if (m && setDate(fn(), m.index, m.index + m[0].length)) break;
    }
  }
  if (!date) {
    // дни недели: «до пятницы», «в следующий вторник», «к пт»
    m = re(`${NB}(?:(до|к|ко|в|во|на|по)\\s+)?(?:(эт(?:от|у|ой|о)|следующ\\p{L}*|ближайш\\p{L}*|будущ\\p{L}*)\\s+)?${WEEKDAY}${NE}`).exec(t);
    let wd = -1, mode = '';
    if (m) { wd = wdIndex(m[3]); mode = m[2] || ''; }
    else {
      m = re(`${NB}(?:до|к|в|во|на)\\s+(пн|вт|ср|чт|пт|сб|вс)${NE}`).exec(t);
      if (m) wd = WD_SHORT.indexOf(m[1]);
    }
    if (m && wd >= 0) {
      const cur = wdOf(today);
      let d;
      if (/^след|^буд/.test(mode)) d = addDays(mondayOf(today), 7 + wd);
      else if (/^эт/.test(mode)) d = addDays(mondayOf(today), wd < cur ? wd + 7 : wd);
      else d = addDays(today, ((wd - cur + 7) % 7) || 7);
      setDate(d, m.index, m.index + m[0].length);
    }
  }

  if (!date && !time) return null;
  if (!date) {
    // только время: сегодня, а если оно уже прошло — завтра
    const passed = time <= `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    date = passed ? addDays(today, 1) : today;
  }
  // «срок — пятница», «с дедлайном 25 ноября» — слова срока тоже убираем
  if (dateAt >= 0) {
    const before = t.slice(0, dateAt);
    const lead = /(?:(?:со?|и)\s+)?(?:срок(?:ом)?|дедлайн(?:ом)?|сдать|сдача|выполнить)\s*(?:[:—–-]\s*)?(?:до\s+|к\s+|на\s+)?$/u.exec(before);
    if (lead && /срок|дедлайн/.test(lead[0])) {
      const i = spans.findIndex(([a]) => a === dateAt);
      if (i >= 0) spans[i] = [dateAt - lead[0].length, spans[i][1]];
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  return { date: iso(date), time, spans };
}

/** Текст без кусков spans (лишние пробелы и знаки по краям убираются). */
export function cutSpans(text, spans) {
  let out = '', pos = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a < pos) continue;
    out += text.slice(pos, a) + ' ';
    pos = b;
  }
  out += text.slice(pos);
  return out.replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.;:—–-]+|[\s,;:—–-]+$/g, '')
    .replace(/\s+(?:до|к|ко|в|во|на|по)$/iu, '')
    .trim();
}
