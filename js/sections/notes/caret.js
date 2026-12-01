/* OmniArchive · Заметки — позиция курсора в редактируемом элементе как смещение в тексте.
 * <br> считается одним символом — так же, как в merge.js, поэтому позиция переносится через
 * правки участников командного пространства.
 */

function lengthOf(node) {
  if (node.nodeType === 3) return node.data.length;
  if (node.nodeName === 'BR') return 1;
  let n = 0;
  for (const c of node.childNodes) n += lengthOf(c);
  return n;
}

/** Длина текста элемента. */
export const textLength = (el) => lengthOf(el);

/** Смещение позиции DOM (container, offset) от начала root. */
export function offsetOf(root, container, offset) {
  const r = document.createRange();
  r.setStart(root, 0);
  try { r.setEnd(container, offset); } catch (e) { return 0; }
  return lengthOf(r.cloneContents());
}

/** Позиция DOM для смещения текста. */
export function positionAt(root, offset) {
  let left = Math.max(0, offset);
  const walk = (node) => {
    for (let i = 0; i < node.childNodes.length; i++) {
      const c = node.childNodes[i];
      if (c.nodeType === 3) {
        if (left <= c.data.length) return { node: c, offset: left };
        left -= c.data.length;
      } else if (c.nodeName === 'BR') {
        if (left === 0) return { node, offset: i };
        left -= 1;
      } else if (c.nodeType === 1) {
        const r = walk(c);
        if (r) return r;
      }
    }
    return null;
  };
  return walk(root) || { node: root, offset: root.childNodes.length };
}

/** Выделение внутри root: { start, end } или null, если курсор не в нём. */
export function getCaret(root) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  const start = offsetOf(root, r.startContainer, r.startOffset);
  const end = r.collapsed ? start : offsetOf(root, r.endContainer, r.endOffset);
  return { start, end };
}

/** Поставить курсор (или выделение) по смещениям текста. */
export function setCaret(root, start, end = start) {
  const sel = window.getSelection();
  if (!sel) return;
  const a = positionAt(root, start);
  const b = end === start ? a : positionAt(root, end);
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  sel.removeAllRanges();
  sel.addRange(r);
}

/** Курсор в начале или конце текста. */
export function placeAt(root, where) {
  if (document.activeElement !== root) root.focus({ preventScroll: true });
  setCaret(root, where === 'end' ? textLength(root) : 0);
}

/** Разметка до и после позиции (с сохранением оформления на границе). */
export function splitAt(root, offset) {
  const p = positionAt(root, offset);
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(p.node, p.offset);
  const after = document.createRange();
  after.setStart(p.node, p.offset);
  after.setEnd(root, root.childNodes.length);
  const ser = (r) => { const d = document.createElement('div'); d.appendChild(r.cloneContents()); return d.innerHTML; };
  return [ser(before), ser(after)];
}

/** Прямоугольник курсора (для меню «/» и проверки первой и последней строки). */
export function caretRect() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  const rects = r.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  // пустая строка не даёт прямоугольника — берём начало элемента
  const node = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
  if (!node) return null;
  const child = node.childNodes[r.startOffset];
  const box = (child && child.nodeType === 1 ? child : node).getBoundingClientRect();
  const cs = getComputedStyle(node);
  const lh = parseFloat(cs.lineHeight) || 20;
  const left = box.left + (parseFloat(cs.paddingLeft) || 0);
  const top = box.top + (parseFloat(cs.paddingTop) || 0);
  return { left, right: left, top, bottom: top + lh, width: 0, height: lh };
}

/** Курсор на первой / последней строке элемента (для стрелок вверх и вниз между блоками). */
export function onEdgeLine(root, edge) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  const len = textLength(root);
  const c = getCaret(root);
  if (!c) return false;
  if (edge === 'first' && c.start === 0) return true;
  if (edge === 'last' && c.start === len) return true;
  const r = caretRect();
  if (!r) return true;
  const box = root.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(root).lineHeight) || 20;
  return edge === 'first' ? r.top - box.top < lh * 0.8 : box.bottom - r.bottom < lh * 0.8;
}
