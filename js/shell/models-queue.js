/* OmniArchive — очередь запросов к локальной модели (без DOM: проверяется в Node,
 * tests/models-queue.test.mjs).
 *
 * Движок отвечает одному запросу за раз (llama-server -np 1). Запрос, которого ждёт пользователь
 * (ответ, заметка, вычитка), идёт сразу; фоновый — названия, выжимки, прогрев — по одному и только
 * в простое: не раньше чем через idleMs после запроса пользователя и после набора в ИИ-панели.
 * Прогрев (warm) встаёт в начало очереди и конца набора не ждёт — модель загружается, пока
 * пользователь печатает. Запрос пользователя отменяет идущий фон, и тот повторяется позже с начала.
 */
export function createScheduler({ idleMs = 1500, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const st = { user: 0, lastUser: -Infinity, lastActivity: -Infinity, queue: [], running: null, timer: null };

  function pump() {
    if (st.timer != null) { clearTimer(st.timer); st.timer = null; }
    if (st.running || st.user || !st.queue.length) return;
    const job = st.queue[0];
    const wait = Math.max(st.lastUser + idleMs, job.warm ? -Infinity : st.lastActivity + idleMs) - now();
    if (wait > 0) { st.timer = setTimer(pump, wait); return; }
    st.queue.shift();
    const cur = { job, ctrl: new AbortController(), preempted: false };
    st.running = cur;
    // слот освобождается раньше, чем вызвавший узнает итог: следующий фон уже может идти
    const settle = (fn) => {
      if (st.running === cur) st.running = null;
      fn();
      pump();
    };
    Promise.resolve()
      .then(() => job.run(cur.ctrl.signal))
      .then(
        (r) => settle(() => { if (cur.preempted && !job.aborted) st.queue.unshift(job); else job.resolve(r); }),   // вытеснили — повторим позже
        (e) => settle(() => job.reject(e)),
      );
  }

  return {
    /** Запрос, которого ждёт пользователь: run() → Promise. Идёт сразу, идущий фон уступает. */
    foreground(run) {
      st.user++;
      st.lastUser = now();
      if (st.running && !st.running.preempted) {
        st.running.preempted = true;
        st.running.ctrl.abort();
      }
      return Promise.resolve().then(run).finally(() => {
        st.user--;
        st.lastUser = now();
        pump();
      });
    },

    /** Фоновый запрос: run(signal) → Promise; signal у run — вытеснение или отмена. signal в опциях —
     *  отмена вызвавшим (тогда результат — stopped()); warm — прогрев. */
    background(run, { signal, warm = false, stopped = () => null } = {}) {
      return new Promise((resolve, reject) => {
        const job = { run, warm, resolve, reject, aborted: false };
        if (signal) {
          if (signal.aborted) { resolve(stopped()); return; }
          signal.addEventListener('abort', () => {
            job.aborted = true;
            const i = st.queue.indexOf(job);
            if (i >= 0) { st.queue.splice(i, 1); resolve(stopped()); } else if (st.running && st.running.job === job) st.running.ctrl.abort();
          }, { once: true });
        }
        if (warm) st.queue.unshift(job); else st.queue.push(job);
        pump();
      });
    },

    /** Пользователь печатает или говорит в ИИ-панели — фон подождёт. */
    activity() {
      st.lastActivity = now();
      if (st.queue.length && !st.running && !st.user) pump();
    },

    /** Идёт запрос пользователя. */
    get busy() { return st.user > 0; },
    /** Фоновых запросов в очереди и в работе. */
    get pending() { return st.queue.length + (st.running ? 1 : 0); },
  };
}
