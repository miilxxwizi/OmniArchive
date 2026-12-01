// Модели разделов без DOM: Чаты, Архив, Планы, Заметки (текстовые пути).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as chats from '../js/sections/chats/model.js';
import * as arc from '../js/sections/archive/model.js';
import * as plan from '../js/sections/planner/model.js';
import * as notes from '../js/sections/notes/model.js';

test('Чаты: название, рассуждения, имя файла', () => {
  assert.equal(chats.titleFrom('## как **сварить** борщ?'), 'Как сварить борщ');
  assert.equal(chats.titleFrom('Сколько будет 17 * 23?'), 'Сколько будет 17 * 23');
  const long = chats.titleFrom('Расскажи подробно про историю древнего Рима и его императоров первого века');
  assert.ok(long.endsWith('…') && long.length <= 53, long);
  assert.deepEqual(chats.splitThink('<think>думаю</think>Ответ'), { answer: 'Ответ', reasoning: 'думаю' });
  assert.deepEqual(chats.splitThink('<think>ещё думаю'), { answer: '', reasoning: 'ещё думаю', open: true });
  assert.equal(chats.cleanTitle('Название: «Рецепт борща».'), 'Рецепт борща');
  assert.equal(chats.fileName('a/b:c*?', 'txt'), 'a b c.txt');
  assert.equal(chats.fileName('', 'md'), 'Ответ модели.md');
  assert.equal(chats.htmlTitle('<html><title> Игра </title>'), 'Игра');
});

test('Чаты: контекст под размер модели', () => {
  const msgs = [];
  for (let i = 0; i < 40; i++) {
    msgs.push({ role: 'user', text: `вопрос ${i} ` + 'x'.repeat(600) });
    msgs.push({ role: 'assistant', text: `<think>скрыто</think>ответ ${i} ` + 'y'.repeat(600) });
  }
  const ctx = chats.buildContext(msgs, { system: 'sys', ctx: 4096, reserve: 1024 });
  assert.equal(ctx[0].role, 'system');
  assert.equal(ctx[1].role, 'user', 'после системного — реплика пользователя');
  assert.match(ctx[ctx.length - 1].content, /^ответ 39/, 'самое новое на месте, без рассуждений');
  assert.ok(!ctx.some((m) => m.content.includes('скрыто')));
  const size = ctx.reduce((s, m) => s + m.content.length, 0);
  assert.ok(size <= (4096 - 1024) * 2.6, `влезает в контекст: ${size}`);
  for (let i = 1; i < ctx.length; i++) assert.notEqual(ctx[i].role, ctx[i - 1].role, 'реплики чередуются');
  // недописанные и ошибочные ответы не идут в контекст
  const c2 = chats.buildContext([{ role: 'user', text: 'а' }, { role: 'assistant', text: 'ошибка', status: 'error' }, { role: 'user', text: 'б' }]);
  assert.deepEqual(c2, [{ role: 'user', content: 'а\n\nб' }]);
});

test('Чаты: группы списка по дате', () => {
  const now = +new Date(2026, 10, 26, 12);
  const g = chats.groupChats([
    { id: 1, updated: now - 1000 }, { id: 2, updated: now - 864e5 }, { id: 3, updated: now - 3 * 864e5 },
    { id: 4, updated: now - 20 * 864e5 }, { id: 5, updated: now - 90 * 864e5 }, { id: 6, updated: now - 90 * 864e5, pinned: true },
  ], now);
  assert.deepEqual(g.map((x) => [x.id, x.items.map((c) => c.id)]), [
    ['pinned', [6]], ['today', [1]], ['yesterday', [2]], ['week', [3]], ['month', [4]], ['older', [5]],
  ]);
});

test('Архив: теги и поиск', () => {
  assert.deepEqual(arc.parseTags('#Rust, async ,  #Машинное обучение'), ['rust', 'async', 'машинное-обучение']);
  assert.deepEqual(arc.parseTags('rust rust Rust'), ['rust']);
  const it = { kind: 'article', title: 'Асинхронность в Rust', text: 'Статья про futures и tokio', tags: ['rust', 'async'], updated: 1 };
  const q = (s) => arc.matchItem(it, arc.parseQuery(s));
  assert.ok(q('асинхронности'), 'русские окончания');
  assert.ok(q('#rust tokio'));
  assert.ok(!q('#python'));
  assert.ok(!q('python'));
  assert.ok(q(''));
});

test('Архив: язык кода', () => {
  assert.equal(arc.detectLang('fn main() {\n  println!("hi");\n}'), 'rust');
  assert.equal(arc.detectLang('def f(x):\n    return x * 2'), 'python');
  assert.equal(arc.detectLang('SELECT * FROM users WHERE id = 1;'), 'sql');
  assert.equal(arc.detectLang('{"a": 1}'), 'json');
  assert.equal(arc.detectLang('const a = () => 1;'), 'javascript');
  assert.equal(arc.detectLang('interface A { b: string }'), 'typescript');
  assert.equal(arc.detectLang('Get-ChildItem -Path C:\\'), 'powershell');
  assert.equal(arc.detectLang('.btn { color: red; }'), 'css');
  assert.equal(arc.detectLang('Просто текст'), 'text');
  assert.ok(arc.looksLikeCode('const a = 1;\nconst b = 2;'));
  assert.ok(!arc.looksLikeCode('Обычный текст\nиз двух строк'));
  assert.deepEqual(arc.fencedCode('```py\nprint(1)\n```'), { lang: 'python', code: 'print(1)' });
});

test('Архив: импорт первой версии (data.json)', () => {
  const data = JSON.parse(readFileSync(new URL('../data.json', import.meta.url), 'utf8'));
  const { groups } = arc.fromLegacy(data);
  assert.ok(groups.length > 0, 'группы импортированы');
  assert.ok(groups.some((g) => g.items.length > 0), 'элементы импортированы');
  for (const g of groups) {
    assert.ok(g.name, 'у группы есть название');
    for (const it of g.items) {
      assert.ok(arc.KINDS[it.kind], `вид элемента ${it.kind}`);
      assert.ok(it.title || it.text, 'элемент не пустой');
    }
  }
  assert.throws(() => arc.fromLegacy({ foo: 1 }), /не файл архива/);
});

test('Планы: порядок, поиск, просрочка', () => {
  const a = plan.orderBetween(null, null);
  const b = plan.orderBetween(a, null);
  const mid = plan.orderBetween(a, b);
  assert.ok(a < mid && mid < b, 'дробный порядок между соседями');
  assert.ok(plan.orderBetween(null, a) < a);
  const t = plan.newTask({ title: 'Доделать вёрстку меню', due: '2026-11-20' });
  assert.ok(plan.isLate(t, false, new Date(2026, 10, 26)));
  assert.ok(!plan.isLate(t, true, new Date(2026, 10, 26)), 'выполненная не просрочена');
  const words = plan.queryWords('вёрстки');
  assert.ok(plan.scoreTask(t, words) > 0, 'русские окончания и ё');
  assert.equal(plan.tasksWord(5), '5 задач');
  assert.equal(plan.subtasksWord(2), '2 подзадачи');
});

test('Заметки: текст → блоки → Markdown', () => {
  const blocks = notes.textToBlocks('# Заголовок\n- пункт\n  - вложенный\n1. первый\n[x] сделано\n> цитата\n---\n```js\nlet a = 1 < 2;\n```\n| a | b |\n|---|---|\n| 1 | 2 |');
  assert.deepEqual(blocks.map((b) => b.type), ['h1', 'ul', 'ul', 'ol', 'todo', 'quote', 'divider', 'code', 'table']);
  assert.equal(blocks[2].indent, 1);
  assert.equal(blocks[4].checked, true);
  assert.equal(blocks[7].html, 'let a = 1 &lt; 2;');
  const note = notes.newNote({ title: 'Тест', blocks: blocks.filter((b) => b.type !== 'table') });
  const md = notes.toMarkdown(note);
  assert.match(md, /^# Тест\n/);
  assert.match(md, /\n- пункт\n {2}- вложенный\n1\. первый\n- \[x\] сделано\n/);
  assert.match(md, /```js\nlet a = 1 < 2;\n```/);
});

test('Заметки: операции правок и обратные к ним', () => {
  const note = notes.newNote({ blocks: [notes.newBlock('p', { html: 'один' }), notes.newBlock('p', { html: 'два' })] });
  const [b1, b2] = note.blocks;
  const snapshot = JSON.stringify(note.blocks);
  const ops = [
    { op: 'text', id: b1.id, html: 'ОДИН' },
    { op: 'insert', block: notes.newBlock('h1', { html: 'новый' }), after: b1.id },
    { op: 'move', id: b2.id, after: null },
    { op: 'set', id: b1.id, props: { type: 'quote' } },
    { op: 'delete', id: b1.id },
  ];
  const undo = [];
  for (const op of ops) {
    undo.push(notes.inverseOf(note, op));
    assert.ok(notes.applyOp(note, op), op.op);
  }
  assert.deepEqual(note.blocks.map((b) => b.html), ['два', 'новый']);
  for (const op of undo.reverse()) notes.applyOp(note, op);
  assert.equal(JSON.stringify(note.blocks), snapshot, 'отмена в обратном порядке возвращает заметку');
  assert.equal(notes.applyOp(note, { op: 'delete', id: 'нет-такого' }), false);
  assert.equal(notes.applyOp(note, { op: 'move', id: b1.id, after: b1.id }), false);
});

test('Заметки: текст модели по ходу записи — разбор не чаще раза в 150 мс и не после итога', async () => {
  const { notePreviewer, parseNoteMarkdown } = await import('../js/sections/notes/ai.js');
  let t = 0;
  const timers = [];
  const seen = [];
  const view = notePreviewer((p) => seen.push(p), new Map(), {
    every: 150, now: () => t,
    setTimer: (fn, ms) => { const tm = { fn, at: t + ms, live: true }; timers.push(tm); return tm; },
    clearTimer: (tm) => { tm.live = false; },
  });
  const tick = (ms) => { t += ms; for (const tm of timers) if (tm.live && tm.at <= t) { tm.live = false; tm.fn(); } };
  view.push('# Поход\n\n- море');
  assert.equal(seen.length, 1, 'первый кусок — сразу');
  assert.equal(seen[0].title, 'Поход');
  view.push('# Поход\n\n- море\n- горы');
  view.push('# Поход\n\n- море\n- горы\n- палатка');
  assert.equal(seen.length, 1, 'чаще 150 мс не разбираем');
  tick(160);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].blocks.length, 3, 'показан последний накопленный текст');
  view.push('# Поход\n\n- море\n- горы\n- палатка\n- котелок');
  view.stop();
  tick(200);
  assert.equal(seen.length, 2, 'после итога запоздалый показ не приходит');

  // картинки и графики заметки: пока ответ пишется, потерянные метки не добавляются в конец
  const img = { id: 'img1', type: 'image', src: 'a.png' };
  const keep = new Map([[1, img]]);
  const partial = parseNoteMarkdown('# Заметка\n\nПервый абзац', keep, { partial: true });
  assert.ok(!partial.blocks.includes(img));
  const final = parseNoteMarkdown('# Заметка\n\nПервый абзац', keep);
  assert.equal(final.blocks[final.blocks.length - 1], img, 'в итоге картинка не пропадает');
});
