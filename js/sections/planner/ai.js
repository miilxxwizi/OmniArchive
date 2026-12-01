/* OmniArchive · Планы и задачи — обращения к локальной модели: дробление задачи на подзадачи.
 *
 * Работает, когда модель выбрана и движок установлен (ctx.ai.ready): модель читает название,
 * описание, проект, срок и уже готовые подзадачи и печатает чек-лист — шаги появляются в панели
 * задачи по мере печати. Без модели подзадачи берутся из списка в описании (stepsFromText).
 */
import { cleanText, taskTitle, MAX_SUBTASKS } from './model.js';

const SYSTEM = 'Ты — планировщик задач в приложении OmniArchive и работаешь локально на компьютере пользователя. ' +
  'Разбиваешь задачу на конкретные выполнимые шаги. Пиши по-русски, коротко, без вступлений и пояснений.';

export function createPlannerAI(ctx) {
  let busy = 0;
  return {
    get ready() { return !!(ctx.ai && ctx.ai.ready); },
    get busy() { return busy > 0; },

    /**
     * Подзадачи для задачи. opts: { project, due — подпись срока, count — сколько шагов (0 — 3–8),
     * signal, onItems(список) — по мере печати } → Promise<{ items, stopped }>.
     */
    async subtasks(task, { project = '', due = '', count = 0, signal, onItems } = {}) {
      const lines = [`Задача: ${taskTitle(task)}`];
      const desc = String(task.desc || '').trim();
      if (desc) lines.push(`Описание: ${desc.slice(0, 2500)}`);
      if (project) lines.push(`Проект: ${project}`);
      if (due) lines.push(`Срок: ${due}`);
      const have = (task.subtasks || []).map((s) => s.text).filter(Boolean);
      if (have.length) lines.push(`Уже есть подзадачи (не повторяй их): ${have.slice(0, 30).join('; ')}`);
      const n = count ? `${count}` : '3–8';
      const prompt = 'Разбей задачу на подзадачи — конкретные шаги, каждый можно сделать за один подход ' +
        '(от 15 минут до нескольких часов), в том порядке, в каком их удобно выполнять.\n\n' +
        `${lines.join('\n')}\n\n` +
        `Ответь только списком из ${n} пунктов: каждый с новой строки и начинается с «- ». ` +
        'Пункт — действие в повелительном наклонении (например, «Настроить подключение к базе данных»), ' +
        'без номеров, пояснений и выделения жирным.';
      busy++;
      try {
        const r = await ctx.ai.chat({
          label: 'подзадачи',
          messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
          maxTokens: 600, temperature: 0.4, think: false, signal,
          onDelta: ({ text }) => { if (onItems) onItems(parseSteps(text, false)); },
        });
        return { items: parseSteps(r.text, true).slice(0, count || 12), stopped: !!r.stopped };
      } finally {
        busy--;
      }
    },
  };
}

/** Пункты из ответа модели: строки «- шаг», «1. шаг», «• шаг». final=false — последняя строка
 *  может быть недописана (её показываем, но в итог она попадёт, только когда допишется). */
export function parseSteps(text, final = true) {
  const src = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\r/g, '');
  const raw = src.split('\n');
  const out = [];
  raw.forEach((line, i) => {
    const m = /^\s*(?:[-*•–—]|\d{1,2}[.)])\s+(.+)$/.exec(line);
    if (!m) return;
    if (!final && i === raw.length - 1 && !m[1].trim()) return;
    const s = cleanText(m[1].replace(/\*\*|__|`/g, '').replace(/\s*[.;]$/, ''));
    if (s.length >= 2 && s.length <= 200 && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  });
  return out.slice(0, MAX_SUBTASKS);
}

/** Шаги из описания без модели: список по строкам, через «;» или нумерацию. Меньше двух — пусто. */
export function stepsFromText(desc) {
  const t = String(desc || '').trim();
  if (!t) return [];
  let parts = [];
  const lines = t.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > 1) parts = lines;
  else if (t.includes(';')) parts = t.split(';');
  else if (/(?:^|\s)\d{1,2}[.)]\s/.test(t)) parts = t.split(/(?:^|\s)\d{1,2}[.)]\s+/);
  const out = parts.map((s) => cleanText(s.replace(/^[-*•–—\d.)\s]+/, '')).replace(/[.;]$/, '')).filter((s) => s.length >= 2 && s.length <= 200);
  return out.length >= 2 ? out.map((s) => s[0].toUpperCase() + s.slice(1)).slice(0, MAX_SUBTASKS) : [];
}
