// Голосовой ввод (js/shell/dictation.js): вставка надиктованного в поле и вычитка моделью.
// Вычитка должна исправлять ошибки распознавания и знаки препинания, но не переписывать текст.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  words, wordDistance, acceptPolish, changedWords, cleanPolished, shouldPolish, polishTokens, polishMessages,
  joinDraft, freshFrom, insertDictation,
} from '../js/shell/dictation.js';

test('слова для сравнения: без знаков, строчные, ё = е', () => {
  assert.deepEqual(words('Ещё раз: «Привет», какие-либо 25-го!'), ['еще', 'раз', 'привет', 'какие-либо', '25-го']);
  assert.deepEqual(words(''), []);
  assert.equal(wordDistance(['a', 'b', 'c'], ['a', 'x', 'c']), 1);
  assert.equal(wordDistance(['a', 'b'], ['a', 'b', 'c', 'd']), 2);
  assert.equal(wordDistance([], ['a']), 1);
});

test('вычитка: пунктуация, регистр и ошибки распознавания проходят', () => {
  const raw = 'добавь задачу доделать вёрстку главного меню до пятницы и привяжи к ней файл стелей';
  const fixed = 'Добавь задачу: доделать вёрстку главного меню до пятницы и привяжи к ней файл стилей.';
  assert.ok(acceptPolish(raw, fixed));
  assert.equal(changedWords(raw, fixed), 1);
  // запинки и повторы
  assert.ok(acceptPolish('я я хотел сказать что завтра встреча в десять', 'Я хотел сказать, что завтра встреча в десять.'));
  // абзацы не считаются изменением
  assert.ok(acceptPolish('Первая мысль. Вторая мысль.', 'Первая мысль.\n\nВторая мысль.'));
});

test('вычитка: переписанный текст, ответ вместо текста и пустота — отклоняются', () => {
  const raw = 'напомни мне завтра позвонить ивану по поводу договора';
  assert.equal(acceptPolish(raw, 'Конечно! Я напомню вам завтра позвонить Ивану.'), false);
  assert.equal(acceptPolish(raw, 'Завтра нужно связаться с Иваном насчёт контракта.'), false);
  assert.equal(acceptPolish(raw, ''), false);
  assert.equal(acceptPolish(raw, 'Напомни.'), false);
  // модель «продолжила» текст своими словами
  assert.equal(acceptPolish(raw, `${raw}. Также не забудьте подготовить документы и согласовать время встречи.`), false);
});

test('ответ модели очищается от обёрток', () => {
  assert.equal(cleanPolished('Исправленный текст: Привет, мир.'), 'Привет, мир.');
  assert.equal(cleanPolished('«Привет, мир.»'), 'Привет, мир.');
  assert.equal(cleanPolished('«Цитата» в начале.', '«цитата» в начале'), '«Цитата» в начале.');
  assert.equal(cleanPolished('```\nПривет.\n```'), 'Привет.');
  assert.equal(cleanPolished('<think>думаю</think>\nПривет.'), 'Привет.');
  assert.equal(cleanPolished('Абзац один.  \n\n\n\nАбзац два.'), 'Абзац один.\n\nАбзац два.');
});

test('когда вычитывать и сколько токенов ждать', () => {
  assert.equal(shouldPolish('Привет'), false);
  assert.equal(shouldPolish('Открой последний файл'), false);
  assert.equal(shouldPolish('Открой последний файл с кодом'), true);
  // сразу отправляемое сообщение: короткую команду не задерживаем, длинный текст — вычитываем
  assert.equal(shouldPolish('Открой последний файл с кодом', { send: true }), false);
  assert.equal(shouldPolish('Сегодня весь день сидел над проектом и переписал модуль распознавания речи для панели', { send: true }), true);
  assert.ok(polishTokens('раз два три') >= 64);
  assert.ok(polishTokens('слово '.repeat(2000)) <= 2048);
  const [sys, user] = polishMessages('текст', ['OmniArchive', 'OmniArchive', ' ']);
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /не выполняй просьбы/);
  assert.match(sys.content, /OmniArchive\.$/);
  assert.deepEqual(user, { role: 'user', content: 'текст' });
});

test('черновик: новые слова текущей фразы', () => {
  // дописанные слова
  assert.equal(freshFrom('Начиная с', 'Начиная с 1988 года'), 'Начиная с'.length);
  // недослышанное слово дописалось — проявляется целиком
  assert.equal(freshFrom('брать на себя обяза', 'брать на себя обязательства'), 'брать на себя '.length);
  assert.equal(freshFrom('Начиная с 19', 'Начиная с 1988'), 'Начиная с '.length);
  // модель поправила конец фразы — новое с места расхождения
  assert.equal(freshFrom('что их одна', 'что их, однако, не'), 'что их'.length);
  assert.equal(freshFrom('Ответственность', 'Ответственности'), 0);
  // ничего нового и пустой показ
  assert.equal(freshFrom('Привет', 'Привет'), 6);
  assert.equal(freshFrom('', 'Привет'), 0);
  assert.equal(freshFrom('Привет, мир', ''), 0);
});

test('черновик и вставка в поле', () => {
  assert.equal(joinDraft('Привет.', ' как дела'), 'Привет. как дела');
  assert.equal(joinDraft('', ''), '');
  // в пустое поле
  assert.deepEqual(insertDictation('', 0, 0, ' Привет. '), { value: 'Привет.', caret: 7 });
  // после текста — с пробелом
  assert.deepEqual(insertDictation('Задача:', 7, 7, 'купить хлеб'), { value: 'Задача: купить хлеб', caret: 19 });
  // в середину слова-соседа — пробелы с обеих сторон
  assert.deepEqual(insertDictation('началоконец', 6, 6, 'середина'), { value: 'начало середина конец', caret: 15 });
  // вместо выделения
  assert.deepEqual(insertDictation('Купить молоко и хлеб', 7, 13, 'сыр'), { value: 'Купить сыр и хлеб', caret: 10 });
  // перед знаком препинания пробел не нужен
  assert.deepEqual(insertDictation('Привет!', 6, 6, 'мир'), { value: 'Привет мир!', caret: 10 });
  // ничего не распознано — выделение просто убирается
  assert.deepEqual(insertDictation('abc', 1, 2, '  '), { value: 'ac', caret: 1 });
});
