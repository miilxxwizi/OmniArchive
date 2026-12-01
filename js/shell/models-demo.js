/* OmniArchive — демо-модель для превью интерфейса в браузере (адрес с ?demo).
 *
 * Настоящие модели работают только в настольном приложении. Чтобы в превью можно было
 * проверить чаты, быстрые ответы, историю, выжимки Архива и подзадачи Планов, демо-модель
 * «печатает» заготовленные ответы с Markdown, кодом и рассуждениями. В приложении (и в превью
 * без ?demo) её нет.
 */

export const DEMO_MODEL = { id: 'demo', name: 'Демо-модель', kind: 'llm', path: '', size: 0, source: 'demo' };

const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** Последнее сообщение пользователя — без строки контекста «[раздел … · дата]» (chats/prompts.js). */
const lastUser = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return String(messages[i].content || '').replace(/^\[[^\]\n]*\]\n\n/, '');
  }
  return '';
};

const APP = [
  '<!doctype html>',
  '<html lang="ru">',
  '<head>',
  '<meta charset="utf-8">',
  '<title>Таймер</title>',
  '<style>',
  '  body { margin: 0; height: 100vh; display: grid; place-items: center; background: #181818; color: #ececec; font: 16px system-ui; }',
  '  .t { font-size: 64px; font-variant-numeric: tabular-nums; }',
  '  button { margin: 6px; padding: 8px 18px; border: 0; border-radius: 10px; background: #efefef; color: #141414; font: inherit; cursor: pointer; }',
  '</style>',
  '</head>',
  '<body>',
  '<div>',
  '  <div class="t" id="t">00:00</div>',
  '  <button id="go">Старт</button><button id="reset">Сброс</button>',
  '</div>',
  '<script>',
  '  let s = 0, timer = null;',
  "  const t = document.getElementById('t');",
  "  const show = () => { t.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };",
  "  document.getElementById('go').onclick = (e) => {",
  "    if (timer) { clearInterval(timer); timer = null; e.target.textContent = 'Старт'; return; }",
  "    timer = setInterval(() => { s++; show(); }, 1000); e.target.textContent = 'Пауза';",
  '  };',
  "  document.getElementById('reset').onclick = () => { s = 0; show(); };",
  '</script>',
  '</body>',
  '</html>',
].join('\n');

// ───────── Архив: выжимки и теги ─────────
const sentences = (s) => String(s || '').replace(/\s+/g, ' ').split(/(?<=[.!?…])\s+/).filter((x) => x.length > 20);
function frequent(text, n) {
  const freq = new Map();
  for (const m of String(text || '').toLowerCase().matchAll(/[\p{L}][\p{L}\d+#-]{4,}/gu)) freq.set(m[0], (freq.get(m[0]) || 0) + 1);
  return [...freq].sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
}

/** «Материал для архива…» → строки «Название / Выжимка / Теги», как просит раздел. */
function archiveDescribe(prompt) {
  const body = (/"""\n([\s\S]*?)\n"""/.exec(prompt) || [])[1] || prompt;
  const sum = sentences(body).slice(0, 2).join(' ').slice(0, 260) || body.replace(/\s+/g, ' ').slice(0, 160);
  const lines = [];
  if (/^Название: короткое/m.test(prompt)) lines.push(`Название: ${body.replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().split(/\s+/).slice(0, 4).join(' ')}`);
  lines.push(`Выжимка: ${sum} (демо-выжимка превью)`);
  lines.push(`Теги: ${frequent(body, 3).join(', ') || 'демо'}`);
  return lines.join('\n');
}

/** «Группа архива «…»» → общая выжимка по названиям элементов. */
function archiveGroup(q) {
  const name = (/Группа архива «([^»]+)»/.exec(q) || [])[1] || 'группа';
  const titles = [...q.matchAll(/^\d+\. \[[^\]]+\] «([^»]+)»/gm)].map((m) => m[1]);
  const tags = frequent([...q.matchAll(/Теги: ([^.\n]+)/g)].map((m) => m[1]).join(' '), 3);
  return `Группа «${name}» собирает ${titles.length} ${titles.length === 1 ? 'материал' : titles.length < 5 ? 'материала' : 'материалов'}` +
    `${titles.length ? `: от «${titles[titles.length - 1]}» до «${titles[0]}»` : ''}. ` +
    `${tags.length ? `Главные темы — ${tags.join(', ')}. ` : ''}` +
    'Здесь удобно держать всё, к чему придётся вернуться: готовые решения, примеры и ссылки на первоисточники. ' +
    '(Это демо-выжимка превью — в приложении её напишет выбранная локальная модель.)';
}

// ───────── Планы: подзадачи ─────────
const PLAN_STEPS = [
  [/бэкенд|бекенд|backend|сервер|api/i, ['Описать требования к API и сущности данных', 'Спроектировать схему базы данных', 'Настроить проект и подключение к базе данных', 'Реализовать основные эндпоинты', 'Добавить авторизацию и проверку прав', 'Написать тесты ключевых сценариев', 'Подготовить документацию и развернуть на тестовом сервере']],
  [/в[её]рстк|меню|страниц|дизайн|интерфейс|лендинг|сайт|css|html/i, ['Собрать макет и тексты блока', 'Сверстать разметку', 'Написать стили для основных состояний', 'Проверить вид на узком экране', 'Проверить фокус с клавиатуры и контраст', 'Показать результат и внести правки']],
  [/отч[её]т|доклад|презентац|стать|текст|письм/i, ['Собрать исходные данные и материалы', 'Составить план и структуру', 'Написать черновик', 'Добавить графики и примеры', 'Вычитать и исправить ошибки', 'Отправить на согласование']],
  [/релиз|выпуск|деплой|запуск/i, ['Зафиксировать список изменений', 'Прогнать тесты и проверить сборку', 'Написать заметки о выпуске', 'Выложить сборку', 'Проверить работу после выпуска', 'Сообщить команде и пользователям']],
  [/переезд|ремонт|поездк|отпуск|покупк/i, ['Составить список дел и бюджет', 'Выбрать даты', 'Договориться с нужными людьми', 'Закупить необходимое', 'Сделать основную часть работ', 'Проверить, что ничего не забыто']],
];

/** «Задача: …» от раздела «Планы» → список шагов «- …». */
function planSteps(q) {
  const title = (/^Задача:\s*(.+)$/m.exec(q) || [])[1] || 'задача';
  const n = Number((/списком из (\d+) пункт/.exec(q) || [])[1]) || 6;
  const have = ((/^Уже есть подзадачи[^:]*:\s*(.+)$/m.exec(q) || [])[1] || '').toLowerCase().split(/;\s*/);
  const found = PLAN_STEPS.find(([re]) => re.test(title));
  const steps = found ? found[1] : [`Уточнить цель и критерии готовности: ${title.toLowerCase()}`, 'Собрать нужные материалы', 'Составить план работ', 'Сделать первую версию', 'Проверить результат', 'Доработать и закрыть задачу'];
  return steps.filter((s) => !have.includes(s.toLowerCase())).slice(0, n).map((s) => `- ${s}`).join('\n');
}

/** Страница заметки от демо-модели (Markdown, как у настоящей): написать по просьбе, оформить
 *  продиктованное или доработать готовую заметку. */
function noteDemo(prompt) {
  const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  // доработать: «Вот заметка пользователя в Markdown: … Просьба пользователя: «…»»
  const cur = /^Вот заметка пользователя в Markdown:\s*\n\n([\s\S]*?)\n\nПросьба пользователя: «([\s\S]*?)»/.exec(prompt);
  if (cur) {
    const [, note, ask] = cur;
    const title = (/^#\s+(.+)$/m.exec(note) || [])[1] || 'Заметка';
    const body = note.replace(/^#\s+.+\n?/, '').trim();
    if (/сократ|короче|покороче|кратче/i.test(ask)) {
      const keep = body.split('\n').filter((l) => /^\[\[объект/.test(l.trim()));
      return [`# ${title}`, '', body.split('\n').find((l) => l.trim() && !/^\[\[/.test(l)) || '', ...keep].join('\n');
    }
    return `# ${title}\n\n${body}\n\n## Подробнее\n\n${title} — тема, которую демо-модель дополнила по просьбе «${ask}». ` +
      'В приложении здесь будет текст выбранной локальной модели.\n\n## Главное\n\n- Определение и суть\n- Пример из практики\n- Где это пригодится\n\n' +
      '| Что | Пример |\n|---|---|\n| Основа | Простой случай |\n| Применение | Задача из жизни |';
  }
  // написать: «Пользователь попросил: «…». Напиши эту заметку, её название — «…».»
  const ask = /^Пользователь попросил: «([\s\S]*?)»\.\n/.exec(prompt);
  if (ask) {
    const title = (/её название — «([^»]+)»/.exec(prompt) || [])[1] || capital(ask[1].replace(/^.*?(?:про|о|об|что такое)\s+/i, '').replace(/[.!?]+$/, '').slice(0, 40)) || 'Заметка';
    if (/Пиши подробно/.test(prompt)) {
      return `# ${title}\n\n${title} — демо-объяснение превью: в приложении его напишет выбранная локальная модель.\n\n` +
        `## Суть\n\nКоротко о главном: что такое ${title.toLowerCase()} и зачем это знать.\n\n## Пример\n\n1. Берём простой случай.\n2. Разбираем его по шагам.\n3. Проверяем результат.\n\n` +
        '## Где пригодится\n\n- В учёбе\n- В работе\n- В повседневных задачах';
    }
    return `# ${title}\n\n${title} — краткое демо-описание: в приложении его напишет выбранная локальная модель.`;
  }
  // оформить продиктованное: только то, что сказал пользователь
  const said = /^Пользователь надиктовал заметку: «([\s\S]*?)»/.exec(prompt);
  if (said) {
    const title = (/Первая строка ответа — «# ([^»]+)»/.exec(prompt) || [])[1] || 'Заметка';
    const text = said[1].replace(/^.*?заметк\S*[^:]*:\s*/i, '').trim();
    const items = text.split(/,\s*/).filter(Boolean);
    return `# ${title}\n\n` + (items.length > 2 ? items.map((x) => `- ${capital(x.trim())}`).join('\n') : capital(text));
  }
  return '';
}

/** Заготовленный ответ на вопрос (с упоминанием, что это демо). */
function answerFor(q, system) {
  if (/планировщик задач/.test(system)) return planSteps(q);
  if (/^Группа архива «/.test(q)) return archiveGroup(q);
  const t = q.toLowerCase();
  const quoted = q.length > 90 ? q.slice(0, 88).trimEnd() + '…' : q;
  if (/приложени|таймер|секундомер|калькулятор|игр|html|страниц/.test(t) || /веб-приложени/i.test(system)) {
    return `Готово — вот небольшое приложение одним HTML-файлом. Нажмите **«Запустить»** над кодом, чтобы попробовать его прямо здесь.\n\n\`\`\`html\n${APP}\n\`\`\`\n\n` +
      '*Это демо-ответ превью: настоящая модель работает в настольном приложении.*';
  }
  if (/код|функци|скрипт|python|питон|javascript|js\b|программ/.test(t)) {
    return 'Вот пример на JavaScript — функция считает слова в тексте:\n\n' +
      '```js\nfunction countWords(text) {\n  // разбиваем по пробелам и убираем пустые части\n  return text.trim().split(/\\s+/).filter(Boolean).length;\n}\n\nconsole.log(countWords(\'Привет, мир!\')); // 2\n```\n\n' +
      'Как это работает:\n\n1. `trim()` убирает пробелы по краям.\n2. `split(/\\s+/)` делит строку по любым пробельным символам.\n3. `filter(Boolean)` отбрасывает пустые строки.\n\n' +
      '*Это демо-ответ превью — в приложении ответит выбранная локальная модель.*';
  }
  if (/таблиц|сравн/.test(t)) {
    return 'Сравнение в таблице:\n\n| Модель | Размер | Скорость |\n|---|---|---|\n| Qwen3.5 2B | 1,2 ГБ | очень быстро |\n| Qwen3.5 4B | 2,6 ГБ | быстро |\n| Gemma 4 12B | 6,6 ГБ | медленнее, но точнее |\n\n' +
      '*Это демо-ответ превью.*';
  }
  return `Вы спросили: «${quoted}».\n\nЭто **демо-режим** превью в браузере — ответ заготовлен заранее, чтобы показать, как выглядят чаты:\n\n` +
    '- ответ печатается постепенно, его можно **остановить**;\n- работает Markdown: *курсив*, `код`, списки и таблицы;\n- запрос из другого раздела попадает во вкладку «История».\n\n' +
    'В настольном приложении на этот вопрос ответит выбранная локальная модель — прямо на этом компьютере, без интернета.';
}

/** Действие в приложении (инструмент app_command), как его выбрала бы настоящая модель:
 *  «Напомни мне завтра позвонить Ивану» → «Добавь задачу: завтра позвонить Ивану». */
function demoTool(q, tools) {
  if (!(tools || []).some((t) => t && t.function && t.function.name === 'app_command')) return null;
  const m = /(?:^|\s)(?:напомни(?:те)?(?:\s+мне)?|не\s+забыть|запланируй(?:те)?)\s+(.+)$/i.exec(q.trim());
  if (!m) return null;
  return { name: 'app_command', arguments: { section: 'planner', command: `Добавь задачу: ${m[1].replace(/[.!]+$/, '')}` } };
}

async function stream(text, onPiece, signal, speed = 14) {
  let i = 0;
  while (i < text.length) {
    if (signal && signal.aborted) return false;
    const n = 2 + Math.floor(Math.random() * 4);
    onPiece(text.slice(i, i + n));
    i += n;
    await sleep(speed, signal);
  }
  return true;
}

// ───────── голосовой ввод ─────────
/** Демо-диктовка: две фразы, во второй — слово, распознанное с ошибкой («стелей»). */
const DICTATION = [
  'Добавь задачу доделать вёрстку главного меню до пятницы.'.split(' '),
  'И привяжи к ней файл стелей.'.split(' '),
];

/** Вычитка демо-моделью: исправляет ошибку распознавания и знаки препинания. */
const demoPolish = (text) => text.replace(/стелей/g, 'стилей').replace(/^Добавь задачу (\S)/, 'Добавь задачу: $1')
  .replace(/до пятницы\. И привяжи/, 'до пятницы и привяжи');

export function createDemo() {
  let warm = false;
  return {
    models: [DEMO_MODEL],

    /** Диктовка по ходу речи (как stt_stream_* в приложении): слова «слышны» по мере звука. */
    sttStream({ onText } = {}) {
      let samples = 0, closed = false, last = '';
      const all = DICTATION.flat().length;
      const update = () => {
        let heard = Math.min(all, Math.floor(samples / 16000 / 0.3));
        const committed = [];
        let partial = [];
        for (const p of DICTATION) {
          // фраза закрепляется после паузы — ещё через два «слова» звука
          if (heard >= p.length + 2) { committed.push(p.join(' ')); heard -= p.length; } else { partial = p.slice(0, Math.max(0, heard)); break; }
        }
        const ev = { kind: 'text', committed: committed.join(' '), partial: partial.join(' ').replace(/[.,]$/, '') };
        const key = ev.committed + '|' + ev.partial;
        if (key !== last && onText) { last = key; onText(ev); }
      };
      return {
        push(pcm) { if (!closed) { samples += pcm.length; update(); } },
        async finish() { closed = true; await sleep(350); return DICTATION.map((p) => p.join(' ')).join(' '); },
        cancel() { closed = true; },
      };
    },

    /** Ответ по частям — как настоящий движок: onStatus('loading' | 'generating'), onProgress — ход
     *  чтения промпта (у первого запроса, пока начало не «в кэше»), onDelta. */
    async chat({ messages = [], think = false, tools, toolChoice, onDelta, onStatus, onProgress, signal } = {}) {
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      const q = lastUser(messages);
      const cold = !warm;
      if (!warm) {
        if (onStatus) onStatus('loading');
        await sleep(700, signal);
        warm = true;
      }
      if (onStatus) onStatus('generating');
      if (cold && onProgress) {
        // как на процессоре без кэша: длинное начало промпта читается заметное время
        const total = 1100;
        for (const done of [0, 256, 512, 768, 1024]) {
          if (signal && signal.aborted) break;
          onProgress({ processed: done, total, cache: 0 });
          await sleep(220, signal);
        }
        onProgress({ processed: total, total, cache: 0 });
      }
      await sleep(250, signal);
      if (/распознанный из диктовки/.test(system)) {
        const out = demoPolish(q);
        if (onDelta) onDelta({ text: out, reasoning: '' });
        return { text: out, reasoning: '', finish: 'stop', stopped: !!(signal && signal.aborted), timings: null };
      }
      // страница заметки — по частям, как у настоящей модели (Заметки показывают её по ходу)
      if (/ведёшь заметки/.test(system)) {
        let text = '';
        const ok = await stream(noteDemo(q), (p) => { text += p; if (onDelta) onDelta({ text, reasoning: '' }); }, signal, 18);
        return { text, reasoning: '', finish: 'stop', stopped: !ok, timings: null };
      }
      const call = toolChoice === 'none' ? null : demoTool(q, tools);
      if (call && !(signal && signal.aborted)) return { text: '', reasoning: '', finish: 'tool_calls', stopped: false, timings: null, toolCalls: [call] };
      let text = '', reasoning = '';
      const t0 = performance.now();
      let ok = true;
      if (think) {
        const plan = `Пользователь спрашивает: «${q.slice(0, 80)}». Сначала пойму, что именно нужно, потом отвечу коротко и по делу, с примером.`;
        ok = await stream(plan, (p) => { reasoning += p; if (onDelta) onDelta({ text, reasoning }); }, signal, 10);
      }
      if (ok) ok = await stream(answerFor(q, system), (p) => { text += p; if (onDelta) onDelta({ text, reasoning }); }, signal);
      const sec = Math.max(0.1, (performance.now() - t0) / 1000);
      return { text, reasoning, finish: 'stop', stopped: !ok, timings: { predicted_n: Math.round(text.length / 3), predicted_per_second: Math.round(text.length / 3 / sec) } };
    },

    /** Короткий ответ целиком (названия чатов и заметок, выжимки Архива). */
    async generate({ prompt = '', system = '' } = {}) {
      await sleep(200);
      if (/личный архив/.test(system) && /^Выжимка:/m.test(prompt)) return archiveDescribe(prompt);
      if (/ведёшь заметки/.test(system)) { await sleep(500); return noteDemo(prompt); }
      const m = /Пользователь:\s*([^\n]+)/.exec(prompt) || /(?:Сообщение|Заметка)[^:\n]*:\s*([\s\S]+)$/i.exec(prompt);
      const src = (m ? m[1] : prompt).replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().split(/\s+/).slice(0, 4).join(' ');
      return src ? src[0].toUpperCase() + src.slice(1) : 'Новый диалог';
    },
  };
}
