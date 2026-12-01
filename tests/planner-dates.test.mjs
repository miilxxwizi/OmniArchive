// Сроки Планов из речи: parseDue / cutSpans / daysLeft / dueInfo (js/sections/planner/dates.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDue, cutSpans, daysLeft, fromIso, normTime, dueBucket } from '../js/sections/planner/dates.js';

// четверг, 26 ноября 2026, 10:00 (местное время — тесты не зависят от часового пояса)
const NOW = new Date(2026, 10, 26, 10, 0);
const due = (text, now = NOW) => {
  const r = parseDue(text, now);
  return r && { date: r.date, time: r.time, rest: cutSpans(text, r.spans) };
};

test('дни недели и слова', () => {
  assert.deepEqual(due('Сдать отчёт до пятницы'), { date: '2026-11-27', time: '', rest: 'Сдать отчёт' });
  assert.equal(due('в эту субботу').date, '2026-11-28');
  assert.equal(due('в следующий вторник').date, '2026-12-01');
  assert.equal(due('в четверг').date, '2026-12-03', 'сегодняшний день недели — следующая неделя');
  assert.equal(due('к пт').date, '2026-11-27');
  assert.equal(due('послезавтра').date, '2026-11-28');
  assert.equal(due('вчера').date, '2026-11-25', 'прошедший срок — задача сразу просрочена');
  assert.equal(due('к выходным').date, '2026-11-28');
});

test('время', () => {
  assert.deepEqual(due('Позвонить завтра в 15:00'), { date: '2026-11-27', time: '15:00', rest: 'Позвонить' });
  assert.deepEqual(due('в 7 вечера'), { date: '2026-11-26', time: '19:00', rest: '' });
  assert.deepEqual(due('в 9 утра'), { date: '2026-11-27', time: '09:00', rest: '' }, 'прошедшее время — завтра');
  assert.equal(due('в 15.30').time, '15:30');
  assert.equal(due('в полдень').time, '12:00');
  assert.deepEqual(due('через 2 часа'), { date: '2026-11-26', time: '12:00', rest: '' });
  assert.deepEqual(due('через полчаса'), { date: '2026-11-26', time: '10:30', rest: '' });
});

test('даты числами и с месяцем', () => {
  assert.equal(due('25 ноября').date, '2026-11-25', 'вчерашнее число — этого года');
  assert.equal(due('20 ноября').date, '2027-11-20', 'давно прошедшее — следующего года');
  assert.equal(due('к 1 декабря').date, '2026-12-01');
  assert.equal(due('к 1-му декабря 2027 г.').date, '2027-12-01');
  assert.equal(due('30.11').date, '2026-11-30');
  assert.equal(due('до 10.12.2026').date, '2026-12-10');
  assert.equal(due('2026-12-31').date, '2026-12-31');
  assert.equal(due('к 25-му').date, '2026-12-25', 'число уже прошло — следующего месяца');
  assert.equal(due('до 30 числа').date, '2026-11-30');
});

test('периоды', () => {
  assert.equal(due('через неделю').date, '2026-12-03');
  assert.equal(due('через 3 дня').date, '2026-11-29');
  assert.equal(due('через месяц').date, '2026-12-26');
  assert.equal(due('через 2 месяца').date, '2027-01-26', 'переход через год');
  assert.equal(due('через месяц', new Date(2026, 11, 15)).date, '2027-01-15', 'в декабре');
  assert.equal(due('до конца недели').date, '2026-11-29');
  assert.equal(due('на этой неделе').date, '2026-11-27');
  assert.equal(due('на следующей неделе').date, '2026-11-30');
  assert.equal(due('до конца месяца').date, '2026-11-30');
  assert.equal(due('в следующем месяце').date, '2026-12-01');
  assert.equal(due('до конца года').date, '2026-12-31');
});

test('слова срока убираются из названия', () => {
  assert.equal(due('Отчёт, срок — пятница').rest, 'Отчёт');
  assert.equal(due('Сдать курсовую с дедлайном 1 декабря').rest, 'Сдать курсовую');
  assert.equal(due('Купить подарок к 25-му').rest, 'Купить подарок');
});

test('без срока', () => {
  assert.equal(parseDue('купить молоко', NOW), null);
  assert.equal(parseDue('прочитать 2 главы', NOW), null);
  assert.equal(parseDue('', NOW), null);
});

test('daysLeft, fromIso, normTime, dueBucket', () => {
  assert.equal(daysLeft('2026-11-26', NOW), 0);
  assert.equal(daysLeft('2026-11-25', NOW), -1);
  assert.equal(daysLeft('2026-12-26', NOW), 30);
  assert.equal(daysLeft('', NOW), null);
  assert.equal(fromIso('2026-02-30'), null, 'несуществующая дата');
  assert.equal(normTime('9:05'), '09:05');
  assert.equal(normTime('24:00'), '');
  assert.equal(dueBucket('2026-11-20', NOW), 'late');
  assert.equal(dueBucket('2026-11-26', NOW), 'today');
});
