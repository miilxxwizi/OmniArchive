// Действия модели в приложении (js/sections/chats/actions.js) и память разговора (recentMemory).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, APP_TOOL } from '../js/sections/chats/actions.js';
import { recentMemory, MEMORY_PAIRS, MEMORY_KEEP } from '../js/sections/chats/model.js';
import { ASSISTANT_SYSTEM, PLAIN_SYSTEM, contextLine, withContext, stripToolText, readingPct } from '../js/sections/chats/prompts.js';

/** Приложение понарошку: раздел section принимает любую команду и отвечает уведомлением reply. */
function fakeApp(section = 'notes', reply = 'Готово') {
  const listeners = new Set();
  const sent = [];
  return {
    sent,
    ctx: {
      ai: { ready: true },
      on: (type, fn) => { if (type !== 'toast') return () => {}; listeners.add(fn); return () => listeners.delete(fn); },
      command: ({ text }, out) => {
        sent.push(text);
        out.by = section;
        for (const fn of listeners) fn({ section, text: reply });
        return true;
      },
    },
  };
}
const call = (section, command) => [{ name: 'app_command', arguments: { section, command } }];

test('«Я сказал удалить её» после просьбы про заметку — удаляет (память разговора)', async () => {
  const app = fakeApp('notes', 'Заметка «заметка для Бахи» удалена');
  const recent = [{ q: 'Удали заметку, заметка для бахи.', by: ['notes'] }];
  const r = await createActions(app.ctx).run(call('notes', 'Удали заметку «заметка для Бахи»'), { userText: 'Я сказал удалить её.', recent });
  assert.deepEqual(app.sent, ['Удали заметку «заметка для Бахи»']);
  assert.equal(r.done, true);
  assert.deepEqual(r.by, ['notes']);
  assert.match(r.text, /Заметки:.*удалена/);
});

test('без памяти «удали её» не относится к заметкам — модель ответит текстом', async () => {
  const app = fakeApp();
  const r = await createActions(app.ctx).run(call('notes', 'Удали заметку «X»'), { userText: 'Я сказал удалить её.' });
  assert.deepEqual(app.sent, []);
  assert.equal(r.retry, true);
});

test('удаление — только по прямой просьбе или подтверждению', async () => {
  const app = fakeApp();
  const actions = createActions(app.ctx);
  const r1 = await actions.run(call('notes', 'Удали заметку «Покупки»'), { userText: 'Открой заметку Покупки' });
  assert.deepEqual(app.sent, [], 'пользователь не просил удалять');
  assert.equal(r1.retry, false);
  assert.match(r1.text, /Не стал выполнять/);
  const r2 = await actions.run(call('notes', 'Удали заметку «Покупки»'), { userText: 'Да', recent: [{ q: 'Удали заметку Покупки' }] });
  assert.deepEqual(app.sent, ['Удали заметку «Покупки»'], '«да» после просьбы удалить — согласие');
  assert.equal(r2.done, true);
  const app2 = fakeApp();
  await createActions(app2.ctx).run(call('notes', 'Удали заметку «Покупки»'), { userText: 'Да', recent: [{ q: 'Найди заметку про покупки' }] });
  assert.deepEqual(app2.sent, [], '«да» без просьбы удалить — не согласие на удаление');
});

test('обычный вопрос не превращается в действие из-за прошлых команд', async () => {
  const app = fakeApp('stats');
  const recent = [{ q: 'Я начал программировать', by: ['stats'] }];
  const r = await createActions(app.ctx).run(call('stats', 'Покажи статистику за неделю'), { userText: 'Покажи статистику продаж Apple за 2025 год', recent });
  assert.deepEqual(app.sent, []);
  assert.equal(r.retry, true);
});

test('память: свежие сверху → старые сначала, без текущей, ошибок и незаконченных', () => {
  const now = Date.now();
  const items = [
    { id: 'cur', at: now, q: 'Я сказал удалить её', a: '', pending: true },
    { id: 'h3', at: now - 60e3, kind: 'ai', q: 'Удали заметку, заметка для бахи.', a: '**Заметки:** Открыта заметка «заметка для Бахи»', by: ['notes'] },
    { id: 'h2', at: now - 120e3, kind: 'command', q: 'Создай заметку «заметка для Бахи»', a: 'Создана заметка', by: 'notes' },
    { id: 'h1', at: now - 180e3, kind: 'error', q: 'Привет', a: 'Не удалось ответить' },
    { id: 'old', at: now - 10 * 3600e3, kind: 'command', q: 'Очень старое', a: 'Готово', by: 'planner' },
  ];
  const m = recentMemory(items, { now, skip: 'cur' });
  assert.deepEqual(m.map((x) => x.q), ['Создай заметку «заметка для Бахи»', 'Удали заметку, заметка для бахи.']);
  assert.deepEqual(m.map((x) => x.by), [['notes'], ['notes']]);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: 'x' + i, at: now - i * 1000, kind: 'ai', q: 'q' + i, a: 'a' + i }));
  assert.equal(recentMemory(many, { now }).length, MEMORY_PAIRS);
  const long = recentMemory([{ id: 'l', at: now, kind: 'ai', q: 'вопрос', a: 'я'.repeat(5000) }], { now });
  assert.ok(long[0].a.length <= 400, 'длинный ответ обрезан');
});

test('память: окно «липкое» — начало сдвигается сразу на несколько просьб, а не с каждой', () => {
  const now = Date.now();
  // n просьб в «Истории» (свежие сверху) → какая самая старая попадает в память
  const firstOf = (n) => {
    const items = Array.from({ length: n }, (_, i) => ({ id: 'x' + i, at: now - i * 1000, kind: 'ai', q: 'q' + (n - 1 - i), a: 'a' }));
    const m = recentMemory(items, { now });
    assert.ok(m.length <= MEMORY_PAIRS && (n <= MEMORY_PAIRS || m.length > MEMORY_KEEP), `n=${n}: ${m.length} пар`);
    return m[0].q;
  };
  const starts = Array.from({ length: 16 }, (_, i) => firstOf(i + 1));
  // начало окна меняется редко: при росте с 1 до 16 просьб — не больше трёх раз
  const changes = starts.filter((s, i) => i > 0 && s !== starts[i - 1]).length;
  assert.ok(changes <= 3, `начало менялось ${changes} раз: ${starts.join(' ')}`);
  assert.equal(firstOf(MEMORY_PAIRS), 'q0', 'пока окно не заполнено — все просьбы');
  assert.equal(recentMemory([], { now }).length, 0);
});

test('промпт: начало одно для всех разделов и дней, раздел и дата — в последнем сообщении', () => {
  assert.ok(!/\d{4}/.test(ASSISTANT_SYSTEM), 'в системном тексте нет даты — он не меняется день ото дня');
  assert.ok(!/Заметк|Планы|Архив/.test(ASSISTANT_SYSTEM), 'и раздела нет');
  assert.match(ASSISTANT_SYSTEM, /app_command/);
  assert.doesNotMatch(PLAIN_SYSTEM, /вызовом app_command/);
  const now = new Date(2026, 10, 28, 15, 0);
  const notes = contextLine({ place: 'notes', quick: true, now });
  assert.match(notes, /^\[раздел «Заметки» \(редактор страниц/);
  assert.match(notes, /28 ноября 2026/);
  assert.match(notes, /коротко\]$/);
  assert.equal(contextLine({ place: 'chat', now }).startsWith('[чат · '), true);
  assert.match(contextLine({ now }), /^\[главный экран · /);
  assert.match(contextLine({ place: 'planner', textOnly: true, now }), /ответь текстом, без действий в приложении\]$/);
  const msgs = [{ role: 'system', content: ASSISTANT_SYSTEM }, { role: 'user', content: 'Привет' }, { role: 'assistant', content: 'Здравствуйте' }, { role: 'user', content: 'Что нового?' }];
  const out = withContext(msgs, '[чат]');
  assert.equal(out[1].content, 'Привет', 'прежние сообщения не меняются — их начало берётся из кэша');
  assert.equal(out[3].content, '[чат]\n\nЧто нового?');
  assert.equal(msgs[3].content, 'Что нового?', 'исходные сообщения не трогаем');
});

test('ответ текстом: вызов инструмента, написанный текстом, убирается; ход чтения — в проценты', () => {
  assert.equal(stripToolText('Сейчас отвечу.\n<tool_call>\n<function=app_command>\n</function>\n</tool_call>'), 'Сейчас отвечу.');
  assert.equal(stripToolText('<tool_call><function=app_command><parameter=section>notes'), '');
  assert.equal(stripToolText('Обычный ответ'), 'Обычный ответ');
  assert.equal(readingPct({ processed: 512, total: 1100, cache: 0 }), 47);
  assert.equal(readingPct({ processed: 900, total: 950, cache: 900 }), null, 'почти всё из кэша — проценты не показываем');
  assert.equal(readingPct({ processed: 1100, total: 1100, cache: 0 }), null, 'прочитано — дальше «Думает…»');
  assert.equal(readingPct({ processed: 300, total: 1300, cache: 200 }), 9);
});

test('описание app_command — короткое: оно читается в начале каждого запроса', () => {
  const size = JSON.stringify(APP_TOOL).length;
  assert.ok(size < 2600, `описание инструмента — ${size} знаков`);
});
