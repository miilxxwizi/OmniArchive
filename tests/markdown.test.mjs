// Markdown ответов модели (js/sections/chats/markdown.js): разметка и безопасность.
// Ответ модели — чужой текст: из него не должен получиться ни один исполняемый HTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, inline, toPlain } from '../js/sections/chats/markdown.js';

/** Все теги и атрибуты результата — из разрешённого набора. */
const ALLOWED_TAGS = new Set(['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'span', 'button', 'svg', 'path',
  'circle', 'rect', 'line', 'polyline', 'polygon', 'g']);
function assertSafe(html, src) {
  for (const m of html.matchAll(/<\/?([a-zA-Z][\w-]*)([^>]*)>/g)) {
    const [, tag, attrs] = m;
    assert.ok(ALLOWED_TAGS.has(tag.toLowerCase()), `тег <${tag}> из «${src}»`);
    for (const a of attrs.matchAll(/\s([^\s=]+)(?:="([^"]*)")?/g)) {
      const name = a[1].toLowerCase();
      assert.ok(!/^on/.test(name), `обработчик ${name} из «${src}»`);
      assert.ok(!/^(?:style|src|srcdoc|formaction)$/.test(name), `атрибут ${name} из «${src}»`);
      if (name === 'href') assert.match(a[2], /^(?:https?:\/\/|mailto:)/, `ссылка ${a[2]} из «${src}»`);
    }
  }
}

const EVIL = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[жми](javascript:alert(1))',
  '[жми](https://a.com"onmouseover="alert(1))',
  '[жми](https://a.com" onmouseover="alert(1))',
  'https://a.com/"><script>alert(1)</script>',
  '**<b onclick=x>жирный</b>**',
  '`<script>`',
  '```html\n</code></pre><script>alert(1)</script>\n```',
  '```" onclick="alert(1)\nкод\n```',
  '| a | <img src=x onerror=1> |\n|---|---|\n| <svg onload=1> | b |',
  '> <iframe src="https://evil"></iframe>',
  '- [x] <a href="javascript:1">задача</a>',
  '\u00000\u0000 и `код`',
  '[a](mailto:x@y.z?subject="><script>)',
  '<<script>script>alert(1)<</script>/script>',
];

test('чужой HTML не исполняется', () => {
  for (const src of EVIL) {
    assertSafe(renderMarkdown(src), src);
    assertSafe(renderMarkdown(src, { streaming: true }), src);
  }
});

test('строчная разметка', () => {
  assert.equal(inline('**жирный** и *курсив*'), '<strong>жирный</strong> и <em>курсив</em>');
  assert.equal(inline('~~нет~~ `a < b`'), '<del>нет</del> <code>a &lt; b</code>');
  assert.equal(inline('[сайт](https://example.com)'), '<a href="https://example.com" data-link>сайт</a>');
  assert.equal(inline('см. https://example.com/a.'), 'см. <a href="https://example.com/a" data-link>https://example.com/a</a>.');
  assert.equal(inline('snake_case_name и 2*3*4'), 'snake_case_name и 2*3*4', 'подчёркивания и звёздочки внутри слов — не курсив');
  assert.equal(inline('строка\nвторая'), 'строка<br>вторая');
});

test('блоки', () => {
  assert.equal(renderMarkdown('# Заголовок'), '<h1>Заголовок</h1>');
  assert.equal(renderMarkdown('---'), '<hr>');
  assert.equal(renderMarkdown('> цитата'), '<blockquote><p>цитата</p></blockquote>');
  assert.equal(renderMarkdown('3. три\n4. четыре'), '<ol start="3"><li>три</li><li>четыре</li></ol>');
  assert.equal(renderMarkdown('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  const t = renderMarkdown('| a | b |\n|:-|-:|\n| 1 | 2 \\| 3 |');
  assert.match(t, /<th style="text-align:right">b<\/th>/);
  assert.match(t, /<td style="text-align:right">2 \| 3<\/td>/);
  const task = renderMarkdown('- [x] готово\n- [ ] нет');
  assert.equal((task.match(/class="md-task"/g) || []).length, 2);
  assert.equal((task.match(/md-check on/g) || []).length, 1);
});

test('блок кода: язык, кнопки, недописанный', () => {
  const html = renderMarkdown('```js\nconst a = 1 < 2;\n```', { codeActions: () => [{ id: 'run', icon: 'play', label: 'Запустить' }] });
  assert.match(html, /data-lang="js"/);
  assert.match(html, /JavaScript/);
  assert.match(html, /data-code="run"/);
  assert.match(html, /data-code="copy"/);
  assert.match(html, /const a = 1 &lt; 2;/);
  const open = renderMarkdown('```py\nprint(1)', { streaming: true });
  assert.match(open, /class="md-code open"/, 'ответ ещё печатается — блок открыт');
  assert.match(renderMarkdown('```\n<!doctype html><p>x</p>\n```'), /data-lang="html"/, 'HTML узнаётся без указания языка');
});

test('курсор печати — в конце последнего блока', () => {
  const html = renderMarkdown('Абзац\n\n- пункт', { streaming: true });
  assert.match(html, /<li>пункт<span class="md-caret"[^>]*><\/span><\/li><\/ul>$/);
  assert.match(renderMarkdown('', { streaming: true }), /md-caret/);
});

test('простой текст для заметок', () => {
  const md = '## План:\n\n1. **Первый** шаг\n2. Второй — [ссылка](https://a.com)\n\n```\ncode\n```';
  assert.equal(toPlain(md), 'План\n\n1. Первый шаг\n2. Второй — ссылка (https://a.com)\n\ncode');
});
