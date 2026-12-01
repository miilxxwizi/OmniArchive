/* OmniArchive · Чаты с ИИ — быстрые ответы прямо над ИИ-панелью в любом разделе.
 *
 * Вопрос, который не взял ни один раздел (не команда Проводнику или Заметкам), отвечает выбранная
 * модель — не переключаясь в «Чаты». Карточка показывает до трёх пар; «Продолжить в Чатах» переносит
 * их в новый чат. Каждая пара «вопрос — ответ» попадает в «Историю», и из неё же модель помнит разговор:
 * недавние просьбы во всех разделах вместе с ответами приложения (`recentMemory` в model.js) — так
 * «удали её» после «Открой заметку X» понятно и после закрытия карточки.
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { hasOverlay } from '../../shell/ui.js';
import { SECTIONS } from '../../shell/sections.js';
import { renderMarkdown } from './markdown.js';
import { readAttachment, buildContext, splitThink, recentMemory } from './model.js';
import { ASSISTANT_SYSTEM, PLAIN_SYSTEM, contextLine, withContext, stripToolText, readingPct } from './prompts.js';

const KEEP = 3;
const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка');
const sectionTitle = (id) => (SECTIONS.find((s) => s.id === id) || {}).title || '';

export function createQuick(ctx, { history, onContinue, actions = null }) {
  const el = html(`
    <section class="chats-qa" aria-label="Быстрый ответ" hidden>
      <div class="chats-qa-head">
        <span class="chats-qa-mark">${icon('spark')}</span>
        <span class="chats-qa-title">Быстрый ответ</span>
        <span class="chats-qa-sub"></span>
        <span class="chats-qa-acts">
          <button type="button" class="icon-btn" data-qa="copy" data-tip="Копировать ответ" aria-label="Копировать ответ">${icon('copy')}</button>
          <button type="button" class="icon-btn" data-qa="open" data-tip="Продолжить в Чатах" aria-label="Продолжить в Чатах">${icon('external')}</button>
          <button type="button" class="icon-btn" data-qa="close" data-tip="Закрыть" data-kbd="Esc" aria-label="Закрыть">${icon('x')}</button>
        </span>
      </div>
      <div class="chats-qa-body"></div>
      <div class="chats-qa-foot" hidden><button type="button" class="btn btn-quiet btn-sm" data-qa="stop">${icon('stop')}Остановить</button></div>
    </section>`);
  ctx.composer.above.appendChild(el);
  const body = el.querySelector('.chats-qa-body');
  const sub = el.querySelector('.chats-qa-sub');
  const foot = el.querySelector('.chats-qa-foot');

  let thread = [];            // [{ q, files, a, reasoning, status, phase, error, entry, section, model }]
  let job = null;             // { ctrl, pair }
  let raf = 0, timer = 0;

  function pairHtml(p, last) {
    const files = p.files.length ? `<span class="chats-qa-files">${icon('paperclip')}${esc(p.files.join(', '))}</span>` : '';
    let a;
    if (p.status === 'error') a = `<div class="chats-qa-err">${icon('info')}<span>${esc(p.error)}</span></div>`;
    else if (!p.a && p.status === 'streaming') {
      const what = p.phase === 'loading' ? 'Загружаем модель в память…' : p.phase === 'reading' ? 'Читаем вложения…'
        : p.phase === 'prompt' && p.pct != null ? `Читаю запрос… ${p.pct} %`
          : p.phase === 'acting' ? 'Выполняем в приложении…' : p.reasoning ? 'Размышляет…' : 'Думает…';
      a = `<div class="chats-qa-wait"><span class="chats-dots"><i></i><i></i><i></i></span>${what}</div>`;
    } else a = `<div class="chats-qa-a md">${renderMarkdown(p.a, { streaming: p.status === 'streaming' })}</div>`;
    const stopped = p.status === 'stopped' ? '<div class="chats-qa-note">Ответ остановлен</div>' : '';
    return `<div class="chats-qa-pair${last ? ' last' : ''}"><div class="chats-qa-q">${esc(p.q || 'Вложения')}${files}</div>${a}${stopped}</div>`;
  }

  function render() {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = 0;
    timer = 0;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    body.innerHTML = thread.map((p, i) => pairHtml(p, i === thread.length - 1)).join('');
    const last = thread[thread.length - 1];
    const sec = last && SECTIONS.find((s) => s.id === last.section);
    sub.textContent = [last && last.model, sec ? sec.title : 'Главная'].filter(Boolean).join(' · ');
    foot.hidden = !job;
    const done = !job && last && last.status !== 'error';
    el.querySelector('[data-qa="open"]').disabled = !done;
    el.querySelector('[data-qa="copy"]').disabled = !(last && last.a);
    if (atBottom || job) body.scrollTop = body.scrollHeight;
  }
  // не чаще кадра; таймер — когда окно перекрыто и кадры не рисуются
  const schedule = () => { if (!raf) { raf = requestAnimationFrame(render); timer = setTimeout(render, 120); } };

  function show() {
    el.hidden = false;
    el.classList.remove('in');
    void el.offsetWidth;
    el.classList.add('in');
  }

  function stop() {
    if (job) job.ctrl.abort();
  }

  function hide() {
    stop();
    el.hidden = true;
    thread = [];
  }

  async function ask(p) {
    stop();
    const files = (p.files || []).slice(0, 6);
    const model = ctx.ai.model;
    const pair = {
      q: String(p.text || '').trim(), files: files.map((f) => f.name), a: '', reasoning: '', status: 'streaming', phase: files.length ? 'reading' : 'waiting',
      section: p.section, model: model ? model.name : '',
    };
    pair.entry = history.add({ kind: 'ai', q: pair.q, files: pair.files, section: p.section, model: pair.model, a: '', pending: true });
    thread.push(pair);
    if (thread.length > KEEP) thread.splice(0, thread.length - KEEP);
    const ctrl = new AbortController();
    job = { ctrl, pair };
    show();
    render();

    try {
      const attachments = files.length ? await Promise.all(files.map(readAttachment)) : [];
      // память: недавние просьбы из ИИ-панели во всех разделах (и пары этой карточки) с ответами
      // приложения — «удали её», «перенеси это на завтра» понятны и после закрытия карточки
      const memory = recentMemory(history.all(), { skip: pair.entry });
      const msgs = [];
      for (const m of memory) {
        const by = m.by.map(sectionTitle).filter(Boolean).join(', ');
        msgs.push({ role: 'user', text: m.q }, { role: 'assistant', text: m.kind === 'command' && by ? `**${by}:** ${m.a}` : m.a, status: 'done' });
      }
      msgs.push({ role: 'user', text: pair.q, files: attachments });
      // начало запроса одно для всех быстрых ответов и чатов (инструмент и ASSISTANT_SYSTEM) — движок
      // берёт его из кэша; раздел, дата и «коротко» — в начале последнего сообщения (prompts.js)
      const ctxSize = ctx.ai.engine.ctx || 8192;
      if (ctrl.signal.aborted) throw Object.assign(new Error('stopped'), { stopped: true });
      pair.phase = 'waiting';
      schedule();
      const tools = actions ? actions.tools() : undefined;
      // textOnly — ответ текстом с тем же началом (инструмент в промпте остаётся, кэш работает);
      // plain — запасной путь вовсе без инструментов
      const talk = ({ textOnly = false, plain = false } = {}) => ctx.ai.chat({
        messages: withContext(buildContext(msgs, { system: plain ? PLAIN_SYSTEM : ASSISTANT_SYSTEM, ctx: ctxSize, reserve: 1280 }),
          contextLine({ place: p.section, quick: true, textOnly: textOnly || plain })),
        maxTokens: 1280, temperature: 0.6, think: false, signal: ctrl.signal, label: 'быстрый ответ',
        tools: plain ? undefined : tools, toolChoice: textOnly ? 'none' : undefined,
        onStatus: (s) => { pair.phase = s; schedule(); },
        onProgress: (pr) => { const pct = readingPct(pr); pair.pct = pct; pair.phase = pct == null ? 'generating' : 'prompt'; schedule(); },
        onDelta: ({ text, reasoning }) => { pair.a = stripToolText(splitThink(text).answer); pair.reasoning = reasoning; schedule(); },
      });
      let r = await talk();
      let answer = splitThink(r.text).answer.trim();
      // модель решила действовать: команда уходит разделу, его ответ — ответ на просьбу
      if (!r.stopped && actions && r.toolCalls && r.toolCalls.length) {
        pair.a = '';
        pair.phase = 'acting';
        schedule();
        const done = await actions.run(r.toolCalls, { userText: pair.q, files, recent: memory });
        if (done.by.length) pair.by = done.by;
        if (done.retry) {
          // действие оказалось не к месту — обычный ответ текстом
          pair.phase = 'generating';
          r = await talk({ textOnly: !!tools });
          answer = stripToolText(splitThink(r.text).answer);
          if (!answer && !r.stopped && tools) {
            r = await talk({ plain: true });
            answer = stripToolText(splitThink(r.text).answer);
          }
        } else {
          answer = [answer, done.text].filter(Boolean).join('\n\n');
        }
      }
      pair.a = answer;
      pair.status = r.stopped ? 'stopped' : 'done';
    } catch (e) {
      if (e && e.stopped) pair.status = 'stopped';
      else { pair.status = 'error'; pair.error = errText(e); }
    }
    if (job && job.pair === pair) job = null;
    history.update(pair.entry, {
      a: pair.a || (pair.status === 'error' ? `Не удалось ответить: ${pair.error}` : 'Ответ остановлен'),
      kind: pair.status === 'error' ? 'error' : 'ai', pending: false, stopped: pair.status === 'stopped' || undefined,
      by: pair.by || undefined,    // какие разделы выполнили просьбу — для памяти разговора
    });
    if (!el.hidden) render();
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-qa]');
    if (!b) return;
    const last = thread[thread.length - 1];
    if (b.dataset.qa === 'close') hide();
    else if (b.dataset.qa === 'stop') stop();
    else if (b.dataset.qa === 'copy' && last && last.a) {
      try { await navigator.clipboard.writeText(last.a); flash(b); } catch (err) { ctx.toast('Не удалось скопировать'); }
    } else if (b.dataset.qa === 'open' && thread.length && !job) {
      const pairs = thread.filter((x) => x.status !== 'error' && x.a);
      hide();
      onContinue(pairs);
    }
  });

  function flash(b) {
    const prev = b.innerHTML;
    b.innerHTML = icon('check');
    setTimeout(() => { b.innerHTML = prev; }, 1200);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || el.hidden || hasOverlay() || e.defaultPrevented) return;
    if (document.querySelector('.composer.recording')) return;   // Esc отменяет запись голоса
    if (job) stop(); else hide();
  });

  return {
    ask,
    hide,
    get visible() { return !el.hidden; },
  };
}
