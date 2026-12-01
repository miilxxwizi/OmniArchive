// Очередь запросов к модели (js/shell/models-queue.js): запросы пользователя — сразу, фон — в простое
// и уступает им; прогрев — без ожидания конца набора.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from '../js/shell/models-queue.js';

/** Часы и таймеры понарошку: время двигаем сами. */
function fakeClock() {
  let t = 0;
  const timers = new Map();
  let seq = 0;
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    async advance(ms) {
      t += ms;
      for (const [id, tm] of [...timers]) if (tm.at <= t) { timers.delete(id); tm.fn(); }
      await flush();
    },
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Запрос понарошку: завершается, когда скажем; отмена (signal) — сразу «остановлен». */
function fakeJob(log, name) {
  let done;
  const run = (signal) => new Promise((resolve) => {
    log.push(`start ${name}`);
    done = (v) => resolve(v);
    if (signal) signal.addEventListener('abort', () => { log.push(`abort ${name}`); resolve({ stopped: true }); }, { once: true });
  });
  return { run, finish: (v) => done(v) };
}

test('фон ждёт простоя после запроса пользователя и набора', async () => {
  const clock = fakeClock();
  const q = createScheduler({ idleMs: 1500, ...clock });
  const log = [];
  const user = fakeJob(log, 'user');
  const p1 = q.foreground(() => user.run());
  const bg = fakeJob(log, 'bg');
  const p2 = q.background((s) => bg.run(s));
  await flush();
  assert.deepEqual(log, ['start user'], 'пока идёт запрос пользователя, фон не начинается');
  user.finish('ответ');
  assert.equal(await p1, 'ответ');
  await clock.advance(1000);
  assert.deepEqual(log, ['start user'], 'сразу после ответа — ещё рано');
  q.activity();                                   // пользователь печатает
  await clock.advance(1000);
  assert.deepEqual(log, ['start user'], 'набор откладывает фон');
  await clock.advance(600);
  assert.deepEqual(log, ['start user', 'start bg']);
  bg.finish('название');
  assert.equal(await p2, 'название');
});

test('запрос пользователя вытесняет фон, и тот повторяется позже', async () => {
  const clock = fakeClock();
  const q = createScheduler({ idleMs: 1500, ...clock });
  const log = [];
  const runs = [];
  const p = q.background((s) => { const j = fakeJob(log, `bg${runs.length + 1}`); runs.push(j); return j.run(s); });
  await flush();
  assert.deepEqual(log, ['start bg1'], 'в простое фон идёт сразу');
  const user = fakeJob(log, 'user');
  const pu = q.foreground(() => user.run());
  await flush();
  assert.deepEqual(log, ['start bg1', 'abort bg1', 'start user']);
  user.finish('ответ');
  await pu;
  await clock.advance(1600);
  assert.deepEqual(log.slice(-1), ['start bg2'], 'фон начат заново');
  runs[1].finish('итог');
  assert.equal(await p, 'итог', 'вызвавший получает итог повтора, а не «остановлен»');
  assert.equal(q.pending, 0);
});

test('отмена вызвавшим: из очереди — сразу stopped(), идущий — останавливается', async () => {
  const clock = fakeClock();
  const q = createScheduler({ idleMs: 1500, ...clock });
  const log = [];
  const user = fakeJob(log, 'user');
  const pu = q.foreground(() => user.run());
  const ctrl = new AbortController();
  const p = q.background((s) => fakeJob(log, 'bg').run(s), { signal: ctrl.signal, stopped: () => 'отменён' });
  ctrl.abort();
  assert.equal(await p, 'отменён');
  user.finish();
  await pu;
  await clock.advance(2000);
  assert.ok(!log.includes('start bg'), 'отменённый фон не запускается');

  const ctrl2 = new AbortController();
  const running = fakeJob(log, 'bg2');
  const p2 = q.background((s) => running.run(s), { signal: ctrl2.signal });
  await flush();
  assert.ok(log.includes('start bg2'));
  ctrl2.abort();
  assert.deepEqual(await p2, { stopped: true });
});

test('прогрев — впереди очереди и не ждёт конца набора', async () => {
  const clock = fakeClock();
  const q = createScheduler({ idleMs: 1500, ...clock });
  const log = [];
  q.activity();
  const title = fakeJob(log, 'title');
  q.background((s) => title.run(s));
  const warm = fakeJob(log, 'warm');
  const pw = q.background((s) => warm.run(s), { warm: true });
  await flush();
  assert.deepEqual(log, ['start warm'], 'прогрев идёт, пока пользователь печатает; название ждёт');
  warm.finish('ok');
  await pw;
  await clock.advance(1600);
  assert.deepEqual(log, ['start warm', 'start title']);
  title.finish();
});

test('ошибка фонового запроса доходит до вызвавшего, очередь идёт дальше', async () => {
  const clock = fakeClock();
  const q = createScheduler({ idleMs: 0, ...clock });
  const bad = q.background(() => Promise.reject(new Error('движок не отвечает')));
  await assert.rejects(bad, /движок не отвечает/);
  const ok = await q.background(() => Promise.resolve(42));
  assert.equal(ok, 42);
});
