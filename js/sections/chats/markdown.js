/* OmniArchive · Чаты с ИИ — Markdown ответов модели → безопасный HTML.
 *
 * Заголовки, абзацы, **жирный**, *курсив*, ~~зачёркнутый~~, `код`, блоки кода с языком и кнопками,
 * списки (вложенные, нумерованные, задачи), цитаты, таблицы, разделители, ссылки (http, https, mailto).
 * Весь текст экранируется — HTML из ответа модели не выполняется. Недописанный блок кода
 * (ответ ещё печатается) показывается как блок кода.
 */
import { esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const LIST = /^(\s*)([-*+•]|\d{1,9}[.)])(\s+)(.*)$/;
const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const LANG_NAMES = {
  js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript', py: 'Python', python: 'Python',
  html: 'HTML', css: 'CSS', json: 'JSON', sh: 'Shell', bash: 'Bash', ps1: 'PowerShell', powershell: 'PowerShell', sql: 'SQL',
  java: 'Java', cs: 'C#', csharp: 'C#', cpp: 'C++', c: 'C', go: 'Go', rust: 'Rust', rs: 'Rust', php: 'PHP', rb: 'Ruby',
  ruby: 'Ruby', kotlin: 'Kotlin', swift: 'Swift', xml: 'XML', yaml: 'YAML', yml: 'YAML', md: 'Markdown', markdown: 'Markdown',
  jsx: 'JSX', tsx: 'TSX', lua: 'Lua', dart: 'Dart', vue: 'Vue', toml: 'TOML', ini: 'INI', bat: 'Batch', text: 'Текст', txt: 'Текст',
};

/** Markdown → HTML. opts: { streaming — ответ ещё печатается, codeActions(lang, code) → [{ id, icon, label }] }. */
export function renderMarkdown(src, opts = {}) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  return renderBlocks(parseBlocks(lines), opts, true);
}

// ───────── блоки ─────────
function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function isTableStart(lines, i) {
  return lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE_SEP.test(lines[i + 1]);
}

function startsBlock(lines, i) {
  const l = lines[i];
  return FENCE.test(l) || HEAD.test(l) || HR.test(l) || QUOTE.test(l) || LIST.test(l) || isTableStart(lines, i);
}

function parseBlocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m = FENCE.exec(line);
    if (m) {
      const indent = m[1].length, mark = m[2][0], len = m[2].length;
      const close = new RegExp(`^\\s*\\${mark}{${len},}\\s*$`);
      const strip = indent ? new RegExp(`^ {0,${indent}}`) : null;
      const body = [];
      let closed = false;
      for (i++; i < lines.length; i++) {
        if (close.test(lines[i])) { closed = true; i++; break; }
        body.push(strip ? lines[i].replace(strip, '') : lines[i]);
      }
      out.push({ t: 'code', lang: (m[3] || '').toLowerCase(), text: body.join('\n'), open: !closed });
      continue;
    }
    if ((m = HEAD.exec(line))) { out.push({ t: 'h', level: m[1].length, text: m[2] }); i++; continue; }
    if (HR.test(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (isTableStart(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push({ t: 'table', head, align, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(QUOTE.exec(lines[i])[1]);
      out.push({ t: 'quote', blocks: parseBlocks(inner) });
      continue;
    }
    if (LIST.test(line)) {
      const r = parseList(lines, i);
      out.push(r.block);
      i = r.next;
      continue;
    }
    const para = [line];
    for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines, i); i++) para.push(lines[i]);
    out.push({ t: 'p', text: para.join('\n') });
  }
  return out;
}

function parseList(lines, i) {
  const items = [];
  while (i < lines.length) {
    const l = lines[i];
    const m = LIST.exec(l);
    if (m && !HR.test(l)) {
      let text = m[4];
      let task = null;
      const tm = /^\[([ xXхХ])\]\s+(.*)$/.exec(text);
      if (tm) { task = tm[1] !== ' '; text = tm[2]; }
      items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), start: parseInt(m[2], 10) || 1, lines: [text], task, children: [] });
      i++;
      continue;
    }
    if (!l.trim()) {
      // пустая строка: список продолжается, если дальше снова пункт или текст с отступом
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && !FENCE.test(lines[j]) && (LIST.test(lines[j]) || /^\s{2,}\S/.test(lines[j]))) { i = j; continue; }
      break;
    }
    // блок кода внутри пункта показываем сразу после списка
    if (FENCE.test(l) || !items.length) break;
    if (/^\s{2,}\S/.test(l) || !startsBlock(lines, i)) { items[items.length - 1].lines.push(l.trim()); i++; continue; }
    break;
  }
  // вложенность — по отступам
  const root = [];
  const stack = [{ indent: -1, children: root }];
  for (const it of items) {
    while (stack.length > 1 && it.indent <= stack[stack.length - 1].indent) stack.pop();
    stack[stack.length - 1].children.push(it);
    stack.push(it);
  }
  return { block: { t: 'list', items: root }, next: i };
}

// ───────── отрисовка ─────────
const CARET = '<span class="md-caret" aria-hidden="true"></span>';

function renderBlocks(blocks, opts, top = false) {
  let out = '';
  blocks.forEach((b, k) => {
    const caret = top && opts.streaming && k === blocks.length - 1 ? CARET : '';
    switch (b.t) {
      case 'code': out += codeBlock(b, opts); break;
      case 'h': out += `<h${b.level}>${inline(b.text)}${caret}</h${b.level}>`; break;
      case 'hr': out += '<hr>'; break;
      case 'table': out += table(b) + caret; break;
      case 'quote': out += `<blockquote>${renderBlocks(b.blocks, opts)}</blockquote>${caret}`; break;
      case 'list': out += list(b.items, caret); break;
      default: out += `<p>${inline(b.text)}${caret}</p>`;
    }
  });
  if (top && opts.streaming && !blocks.length) out += CARET;
  return out;
}

function list(items, caret = '') {
  let out = '';
  let i = 0;
  while (i < items.length) {
    const ordered = items[i].ordered;
    const group = [];
    while (i < items.length && items[i].ordered === ordered) group.push(items[i++]);
    const tag = ordered ? 'ol' : 'ul';
    const start = ordered && group[0].start !== 1 ? ` start="${group[0].start}"` : '';
    out += `<${tag}${start}>` + group.map((it, k) => {
      const last = caret && i >= items.length && k === group.length - 1 && !it.children.length;
      const box = it.task == null ? '' : `<span class="md-check${it.task ? ' on' : ''}" aria-hidden="true">${it.task ? icon('check') : ''}</span>`;
      return `<li${it.task == null ? '' : ' class="md-task"'}>${box}${inline(it.lines.join('\n'))}${last ? caret : ''}` +
        `${it.children.length ? list(it.children, i >= items.length && k === group.length - 1 ? caret : '') : ''}</li>`;
    }).join('') + `</${tag}>`;
  }
  return out;
}

function table(b) {
  const al = (j) => (b.align[j] ? ` style="text-align:${b.align[j]}"` : '');
  const width = Math.max(b.head.length, ...b.rows.map((r) => r.length));
  const row = (r, tag) => `<tr>${Array.from({ length: width }, (_, j) => `<${tag}${al(j)}>${inline(r[j] || '')}</${tag}>`).join('')}</tr>`;
  return `<div class="md-table"><table><thead>${row(b.head, 'th')}</thead><tbody>${b.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>`;
}

function codeBlock(b, opts) {
  const lang = b.lang || (/^\s*(<!doctype html|<html[\s>])/i.test(b.text) ? 'html' : '');
  const extra = opts.codeActions ? opts.codeActions(lang, b.text, b.open) : [];
  const btn = (a) => `<button type="button" class="md-code-btn" data-code="${esc(a.id)}">${icon(a.icon)}<span>${esc(a.label)}</span></button>`;
  const acts = [...extra, { id: 'copy', icon: 'copy', label: 'Копировать' }].map(btn).join('');
  return `<div class="md-code${b.open ? ' open' : ''}" data-lang="${esc(lang)}">` +
    `<div class="md-code-head"><span class="md-code-lang">${esc(LANG_NAMES[lang] || lang || 'Код')}</span><span class="md-code-acts">${acts}</span></div>` +
    `<pre><code>${esc(b.text)}</code></pre></div>`;
}

// ───────── строки ─────────
/** Строчная разметка → HTML (код, ссылки, жирный, курсив, зачёркнутый, переносы строк). */
export function inline(src) {
  const codes = [];
  let s = String(src || '').replace(/(`+)([^`\n]|[^`\n][^\n]*?[^`\n])\1(?!`)/g, (_, ticks, code) => {
    codes.push(code.length > 2 && code.startsWith(' ') && code.endsWith(' ') ? code.slice(1, -1) : code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" data-link>${t}</a>`);
  s = s.replace(/(^|[\s(«])(https?:\/\/[^\s<>()«»]+[^\s<>().,;:!?'«»&])/g, (_, pre, u) => `${pre}<a href="${u}" data-link>${u}</a>`);
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\p{L}\d_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\d_])/gu, '$1<strong>$2</strong>');
  s = s.replace(/(^|[^*\p{L}\d])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\p{L}\d])/gu, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\p{L}\d])_(?=[^\s_])([^_\n]*?[^\s_])_(?![_\p{L}\d])/gu, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  s = s.replace(/(?: {2,}|\\)?\n/g, '<br>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${esc(codes[Number(n)])}</code>`);
}

// ───────── простой текст ─────────
const stripInline = (s) => String(s || '')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
  .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '$1$2')
  .replace(/(^|[^*\p{L}\d])\*([^*\n]+)\*/gu, '$1$2')
  .replace(/~~([^~]+)~~/g, '$1');

/** Markdown → простой текст со структурой (заголовки отдельными строками, списки с «-»):
 *  так ответ превращается в аккуратную заметку. */
export function toPlain(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const parts = [];
  const walk = (blocks, depth = 0) => {
    for (const b of blocks) {
      if (b.t === 'h') parts.push(stripInline(b.text).replace(/[.:]+$/, ''));
      else if (b.t === 'p') parts.push(stripInline(b.text));
      else if (b.t === 'code') parts.push(b.text);
      else if (b.t === 'quote') walk(b.blocks, depth);
      else if (b.t === 'table') parts.push([b.head, ...b.rows].map((r) => r.map(stripInline).join(' | ')).join('\n'));
      else if (b.t === 'list') {
        const rows = [];
        // нумерация — как в HTML: с номера первого пункта, дальше подряд
        const go = (items, lvl) => {
          let n = 0;
          items.forEach((it, k) => {
            n = it.ordered ? (k > 0 && items[k - 1].ordered ? n + 1 : it.start) : 0;
            rows.push(`${'  '.repeat(lvl)}${it.ordered ? `${n}.` : '-'} ${stripInline(it.lines.join(' '))}`);
            go(it.children, lvl + 1);
          });
        };
        go(b.items, depth);
        parts.push(rows.join('\n'));
      }
    }
  };
  walk(parseBlocks(lines));
  return parts.filter(Boolean).join('\n\n');
}
