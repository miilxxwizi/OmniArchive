// Слияние одновременных правок командной работы (js/sections/notes/merge.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, merge3, mapOffset, hunks } from '../js/sections/notes/merge.js';

test('знаки не разрезают теги и сущности', () => {
  assert.deepEqual(tokens('a<b>c</b>&amp;😀'), ['a', '<b>', 'c', '</b>', '&amp;', '😀']);
});

test('простые случаи', () => {
  assert.equal(merge3('abc', 'abc', 'abc'), 'abc');
  assert.equal(merge3('abc', 'abXc', 'abc'), 'abXc');
  assert.equal(merge3('abc', 'abc', 'aYbc'), 'aYbc');
  assert.equal(merge3('abc', 'aZc', 'aZc'), 'aZc');
});

test('непересекающиеся правки применяются обе', () => {
  assert.equal(merge3('Привет мир', 'Привет большой мир', 'Привет мир!'), 'Привет большой мир!');
  assert.equal(merge3('один два три', 'ОДИН два три', 'один два ТРИ'), 'ОДИН два ТРИ');
  assert.equal(merge3('текст', '<b>текст</b>', 'текст.'), '<b>текст</b>.');
});

test('пересекающиеся: сначала чужая, затем своя вставка', () => {
  assert.equal(merge3('кот', 'кот рыжий', 'кот серый'), 'кот рыжий серый');
  // одинаковая правка с двух сторон не дублируется
  assert.equal(merge3('a b c', 'a X c', 'a X c'), 'a X c');
});

test('слияние детерминировано и не теряет вставки', () => {
  const base = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.';
  const theirs = base.replace('dolor', 'DOLOR').replace('elit', 'elit, sed do');
  const mine = base.replace('Lorem', 'Lorem lorem').replace('amet', 'amet!');
  const out = merge3(base, theirs, mine);
  for (const part of ['DOLOR', 'sed do', 'Lorem lorem', 'amet!']) assert.ok(out.includes(part), `${part} в «${out}»`);
  assert.equal(merge3(base, theirs, mine), out);
});

test('разница длинных текстов', () => {
  const a = tokens('x'.repeat(3000));
  const b = tokens('x'.repeat(1500) + 'y' + 'x'.repeat(1500));
  const h = hunks(a, b);
  assert.equal(h.length, 1);
  assert.equal(h[0].b1 - h[0].b0, 1);
});

test('курсор переносится через правку', () => {
  // вставка перед курсором сдвигает его
  assert.equal(mapOffset('abc', 'XXabc', 3), 5);
  // вставка после курсора — не сдвигает
  assert.equal(mapOffset('abc', 'abcXX', 1), 1);
  // теги не занимают места в тексте, <br> — один знак
  assert.equal(mapOffset('ab', '<b>a</b>b', 2), 2);
  assert.equal(mapOffset('ab', 'a<br>b', 2), 3);
  // курсор внутри заменённого куска — в конец новой вставки
  assert.equal(mapOffset('abcdef', 'aXYZf', 3), 4);
});
