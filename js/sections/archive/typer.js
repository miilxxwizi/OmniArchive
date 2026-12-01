/* OmniArchive · Архив — появление текста в текстовом окне: текст печатается ~56 символов
 * в секунду, а перед ним бежит полоса из ~7 «заглушек» — сплошных прямоугольников по контуру
 * глифа. Длинные тексты ускоряются, чтобы появление не тянулось дольше MAX_T.
 */
const CPS = 56;          // символов в секунду
const LEAD = 7;          // длина полосы заглушек
const MAX_T = 1.6;       // с: предел длительности

const glyphs = new Map();
const measure = document.createElement('canvas').getContext('2d');

// Контур глифа относительно его ячейки — для заглушки.
function glyphBox(ch, font) {
  const key = font + '\u0000' + ch;
  let b = glyphs.get(key);
  if (!b) {
    measure.font = font;
    const m = measure.measureText(ch);
    b = `--bl:${(-m.actualBoundingBoxLeft).toFixed(1)}px;--bw:${(m.actualBoundingBoxLeft + m.actualBoundingBoxRight).toFixed(1)}px;` +
        `--bt:${(m.fontBoundingBoxAscent - m.actualBoundingBoxAscent).toFixed(1)}px;--bh:${(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent).toFixed(1)}px`;
    glyphs.set(key, b);
  }
  return b;
}

/** Запускает появление текста элемента. Возвращает { el, done, stop(finish) } или null. */
export function runTyper(el) {
  if (!el) return null;
  const html = el.innerHTML;
  // каждая буква — отдельный невидимый span; пробелы остаются текстом, но занимают шаг
  const steps = [], fonts = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const fontOf = new Map();
  for (const node of nodes) {
    const parent = node.parentNode;
    if (!fontOf.has(parent)) {
      const cs = getComputedStyle(parent);
      fontOf.set(parent, `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
    }
    const font = fontOf.get(parent);
    const frag = document.createDocumentFragment();
    for (const ch of node.data) {
      if (/\s/.test(ch)) {
        frag.appendChild(document.createTextNode(ch));
        steps.push(null);
        fonts.push(null);
        continue;
      }
      const s = document.createElement('span');
      s.className = 'tw';
      s.textContent = ch;
      frag.appendChild(s);
      steps.push(s);
      fonts.push(font);
    }
    parent.replaceChild(frag, node);
  }
  const n = steps.length;
  if (!steps.some(Boolean)) return null;
  const cps = Math.max(CPS, n / MAX_T);
  const lead = Math.min(80, Math.round(LEAD * cps / CPS));

  const h = { el, done: false, raf: 0, stop };
  const t0 = performance.now();
  let blocked = 0, shown = 0;

  function stop(finish) {
    if (h.done) return;
    h.done = true;
    cancelAnimationFrame(h.raf);
    if (finish && el.isConnected) el.innerHTML = html;
  }

  function frame(now) {
    const f = Math.floor((now - t0) / 1000 * cps);
    for (; blocked < Math.min(n, f); blocked++) {
      const s = steps[blocked];
      if (s) { s.style.cssText = glyphBox(s.textContent, fonts[blocked]); s.className = 'tw blk'; }
    }
    for (const to = Math.min(n, f - lead); shown < to; shown++) {
      if (steps[shown]) steps[shown].className = '';
    }
    if (shown >= n) return stop(true);
    h.raf = requestAnimationFrame(frame);
  }
  h.raf = requestAnimationFrame(frame);
  return h;
}
