// Время из речи для Статистики (js/sections/stats/when.js) и суммы (js/sections/stats/model.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, parseRange, parseClock, parseAgo, parseDay, parsePeriod, dayPhrase } from '../js/sections/stats/when.js';
import { fmtDur, fmtClock, parseDurInput, overlap, sum, streak, bestMatch, periodRange, byHourOfDay, HOUR, MIN } from '../js/sections/stats/model.js';

const NOW = new Date(2026, 10, 26, 10, 0);       // четверг
const day = (y, m, d) => +new Date(y, m - 1, d);
const at = (d, h, mi = 0) => +new Date(2026, 10, d, h, mi);

test('длительность', () => {
  const ms = (s) => (parseDuration(s) || {}).ms;
  assert.equal(ms('2 часа'), 2 * HOUR);
  assert.equal(ms('полтора часа'), 1.5 * HOUR);
  assert.equal(ms('час'), HOUR);
  assert.equal(ms('полчаса'), 30 * MIN);
  assert.equal(ms('45 минут'), 45 * MIN);
  assert.equal(ms('1 час 30 минут'), 90 * MIN);
  assert.equal(ms('2,5 ч'), 2.5 * HOUR);
  assert.equal(ms('три с половиной часа'), 3.5 * HOUR);
  assert.equal(ms('минут 20'), 20 * MIN);
  assert.equal(parseDuration('купить молоко'), null);
});

test('промежуток и момент', () => {
  const r = parseRange('с 14 до 16');
  assert.deepEqual([r.from, r.to], [{ h: 14, m: 0 }, { h: 16, m: 0 }]);
  const r2 = parseRange('с 9:30 до 11');
  assert.deepEqual([r2.from, r2.to], [{ h: 9, m: 30 }, { h: 11, m: 0 }]);
  const c = parseClock('в 14:30');
  assert.deepEqual([c.h, c.m], [14, 30]);
  assert.equal(parseClock('с 9 утра').h, 9);
  assert.equal(parseAgo('час назад').ms, HOUR);
  assert.equal(parseAgo('где-то 20 минут назад').ms, 20 * MIN);
  assert.equal(parseAgo('назад в будущее'), null);
});

test('прошедший день', () => {
  const d = (s) => { const r = parseDay(s, NOW); return r && +r.date; };
  assert.equal(d('вчера'), day(2026, 11, 25));
  assert.equal(d('позавчера'), day(2026, 11, 24));
  assert.equal(d('3 дня назад'), day(2026, 11, 23));
  assert.equal(d('в понедельник'), day(2026, 11, 23));
  assert.equal(d('в четверг'), day(2026, 11, 19), 'сегодняшний день недели — прошлый');
  assert.equal(d('в прошлую пятницу'), day(2026, 11, 20));
  assert.equal(d('25 ноября'), day(2026, 11, 25));
  assert.equal(d('30 ноября'), day(2025, 11, 30), 'будущее число — прошлого года');
  assert.equal(d('25.11'), day(2026, 11, 25));
  assert.equal(d('просто текст'), null);
});

test('период отчёта', () => {
  const p = (s) => { const r = parsePeriod(s, NOW); return r && { kind: r.kind, from: r.from, to: r.to, label: r.label }; };
  assert.deepEqual(p('за неделю'), { kind: 'week', from: day(2026, 11, 23), to: day(2026, 11, 30), label: 'на этой неделе' });
  assert.deepEqual(p('на прошлой неделе'), { kind: 'week', from: day(2026, 11, 16), to: day(2026, 11, 23), label: 'на прошлой неделе' });
  assert.deepEqual(p('в этом месяце'), { kind: 'month', from: day(2026, 11, 1), to: day(2026, 12, 1), label: 'в этом месяце' });
  assert.deepEqual(p('в прошлом месяце'), { kind: 'month', from: day(2026, 10, 1), to: day(2026, 11, 1), label: 'в прошлом месяце' });
  assert.deepEqual(p('в октябре'), { kind: 'month', from: day(2026, 10, 1), to: day(2026, 11, 1), label: 'в октябре' });
  assert.equal(p('за октябрь').label, 'в октябре');
  assert.equal(p('за май').label, 'в мае');
  assert.equal(p('в декабре').from, day(2025, 12, 1), 'будущий месяц — прошлого года');
  assert.deepEqual(p('за последние 7 дней'), { kind: 'range', from: day(2026, 11, 20), to: day(2026, 11, 27), label: 'за последние 7 дней' });
  assert.equal(p('за последние 2 недели').label, 'за последние 14 дней');
  assert.equal(p('за всё время').kind, 'all');
  assert.equal(p('в этом году').from, day(2026, 1, 1));
  assert.deepEqual(p('вчера'), { kind: 'day', from: day(2026, 11, 25), to: day(2026, 11, 26), label: 'вчера' });
  assert.equal(p('статистика продаж'), null);
});

test('подписи дня', () => {
  assert.equal(dayPhrase(new Date(2026, 10, 26), NOW), 'сегодня');
  assert.equal(dayPhrase(new Date(2026, 10, 24), NOW), 'позавчера');
  assert.equal(dayPhrase(new Date(2026, 10, 23), NOW), 'в понедельник');
  assert.equal(dayPhrase(new Date(2026, 10, 17), NOW), '17 ноября');
});

test('длительности для показа и ввода', () => {
  assert.equal(fmtDur(0), '0 мин');
  assert.equal(fmtDur(30e3), '< 1 мин');
  assert.equal(fmtDur(30e3, { seconds: true }), '30 с');
  assert.equal(fmtDur(45 * MIN), '45 мин');
  assert.equal(fmtDur(85 * MIN), '1 ч 25 мин');
  assert.equal(fmtDur(2 * HOUR), '2 ч');
  assert.equal(fmtClock(42 * MIN + 13e3), '0:42:13');
  assert.equal(parseDurInput('1:30'), 90 * MIN);
  assert.equal(parseDurInput('1,5 ч'), 90 * MIN);
  assert.equal(parseDurInput('1 ч 20 мин'), 80 * MIN);
  assert.equal(parseDurInput('90'), 90 * MIN);
  assert.equal(parseDurInput('абв'), null);
});

test('суммы: отрезки через полночь и идущий таймер', () => {
  const night = { start: at(25, 23), end: at(26, 1) };
  assert.equal(overlap(night, day(2026, 11, 26), day(2026, 11, 27)), HOUR, 'отрезок делится между днями');
  assert.equal(overlap(night, day(2026, 11, 25), day(2026, 11, 26)), HOUR);
  const running = { start: at(26, 9), end: 0 };
  assert.equal(overlap(running, day(2026, 11, 26), day(2026, 11, 27), +NOW), HOUR, 'идущий таймер — до сейчас');
  assert.equal(sum([night, running], day(2026, 11, 26), day(2026, 11, 27), +NOW), 2 * HOUR);
  const hours = byHourOfDay([{ start: at(26, 8, 30), end: at(26, 9, 30) }], day(2026, 11, 26), day(2026, 11, 27));
  assert.equal(hours[8], 30 * MIN);
  assert.equal(hours[9], 30 * MIN);
});

test('серия дней', () => {
  const e = (d) => ({ start: at(d, 12), end: at(d, 13) });
  assert.equal(streak([e(24), e(25), e(26)], NOW), 3);
  assert.equal(streak([e(24), e(25)], NOW), 2, 'сегодня ещё не занимались — считаем со вчера');
  assert.equal(streak([e(23), e(25)], NOW), 1);
  assert.equal(streak([], NOW), 0);
});

test('периоды дашборда', () => {
  const w = periodRange('week', NOW, { now: NOW });
  assert.equal(w.from, day(2026, 11, 23));
  assert.equal(w.buckets.length, 7);
  assert.equal(w.title, 'Эта неделя');
  const m = periodRange('month', new Date(2026, 1, 10), { now: NOW });
  assert.equal(m.buckets.length, 28);
  const d = periodRange('day', NOW, { now: NOW });
  assert.equal(d.buckets.length, 24);
  assert.equal(d.short, 'сегодня');
});

test('поиск занятия по словам', () => {
  const list = [{ name: 'Программирование' }, { name: 'Учёба' }, { name: 'Работа' }, { name: 'Дизайн' }];
  assert.equal(bestMatch(list, 'программировать').item.name, 'Программирование');
  assert.equal(bestMatch(list, 'учёбу').item.name, 'Учёба');
  assert.equal(bestMatch(list, 'работы над OmniArchive').item.name, 'Работа');
  assert.equal(bestMatch(list, 'английский'), null);
});
