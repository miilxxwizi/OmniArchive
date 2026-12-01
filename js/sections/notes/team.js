/* OmniArchive · Заметки — командные пространства: общие заметки, чат и правки в реальном времени.
 *
 * Пространство ведёт компьютер владельца: он хранит общие заметки и чат, принимает подключения
 * (src-tauri/src/team.rs) и рассылает правки всем участникам в одном порядке. Участники входят по
 * приглашению — в нём адрес владельца и секретный код — и держат у себя копию пространства
 * (без связи её можно читать). Одновременный набор в одном абзаце сливается (merge.js), правки
 * структуры (новые, удалённые, перенесённые блоки) применяются в порядке, в котором их получил
 * владелец. Курсоры участников видны в тексте.
 * В превью интерфейса две вкладки браузера (?profile=a и ?profile=b) соединяются через BroadcastChannel.
 */
import { createBus, prefs } from '../../core/util.js';
import {
  TYPES, TEXTUAL, MAX_INDENT, uid, clone, getField, setField, indexOf, applyOp, newNote,
} from './model.js';
import { cleanInline, codeHtml, htmlToText } from './sanitize.js';
import { merge3 } from './merge.js';
import { normalizeChart } from './chart.js';
import { PROFILE } from './store.js';

const VERSION = 1;
const COLORS = 6;
const CHAT_KEEP = 1000;
const MEDIA_RE = /^[\w-]{1,64}\.(png|jpg|gif|webp|bmp|svg|avif|ico)$/;
const ID_RE = /^[\w-]{1,64}$/;
const MAX_MEDIA = 30 << 20;

// ───────── мелочи ─────────
function randomToken() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
}

export function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Код приглашения: OMNI-… (адреса владельца, порт, номер пространства и секрет). */
export function encodeInvite(inv) {
  const json = JSON.stringify({ v: VERSION, s: inv.space, k: inv.token, a: inv.addresses, p: inv.port, n: inv.name, o: inv.owner });
  return 'OMNI-' + bytesToB64(new TextEncoder().encode(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeInvite(code) {
  const m = String(code || '').trim().match(/OMNI-([A-Za-z0-9_-]{20,})/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const d = JSON.parse(new TextDecoder().decode(b64ToBytes(b64 + '='.repeat((4 - (b64.length % 4)) % 4))));
    if (!d || !ID_RE.test(d.s) || typeof d.k !== 'string' || !Array.isArray(d.a)) return null;
    return { space: d.s, token: d.k, addresses: d.a.map(String).slice(0, 8), port: Number(d.p) || 0, name: String(d.n || 'Командное пространство').slice(0, 80), owner: String(d.o || '').slice(0, 60) };
  } catch (e) {
    return null;
  }
}

// ───────── проверка всего, что пришло по сети ─────────
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const cleanText = (b, field, h) => (b && b.type === 'code' && field === 'html' ? codeHtml(htmlToText(str(h, 200000))) : cleanInline(str(h, 200000)));

export function sanitizeBlock(raw) {
  if (!raw || typeof raw !== 'object' || !ID_RE.test(raw.id) || !TYPES[raw.type]) return null;
  const b = { id: raw.id, type: raw.type };
  if (TEXTUAL.has(b.type)) b.html = cleanText(b, 'html', raw.html);
  if (b.type === 'todo') b.checked = !!raw.checked;
  if (['ul', 'ol', 'todo'].includes(b.type)) b.indent = Math.max(0, Math.min(MAX_INDENT, Math.floor(Number(raw.indent) || 0)));
  if (b.type === 'code') b.lang = str(raw.lang, 20);
  if (b.type === 'image') {
    b.media = MEDIA_RE.test(raw.media || '') ? raw.media : '';
    b.name = str(raw.name, 200);
    b.width = Math.max(15, Math.min(100, Number(raw.width) || 100));
    b.caption = cleanInline(str(raw.caption, 4000));
  }
  if (b.type === 'table') {
    const t = raw.table || {};
    const ids = (a, n) => (Array.isArray(a) ? a.filter((x) => ID_RE.test(x)).slice(0, n) : []);
    b.table = { cols: ids(t.cols, 40), rows: ids(t.rows, 500), head: t.head !== false };
    if (!b.table.cols.length) b.table.cols = [uid('c')];
    if (!b.table.rows.length) b.table.rows = [uid('r')];
    b.cells = {};
    for (const [k, v] of Object.entries(raw.cells || {})) if (/^[\w-]{1,64}:[\w-]{1,64}$/.test(k)) b.cells[k] = cleanInline(str(v, 20000));
  }
  if (b.type === 'chart') b.chart = normalizeChart(raw.chart);
  if (raw.revs && typeof raw.revs === 'object') {
    b.revs = {};
    for (const [k, v] of Object.entries(raw.revs)) if (/^(html|caption|cell:[\w-]+:[\w-]+)$/.test(k)) b.revs[k] = Math.max(0, Math.floor(Number(v) || 0));
  }
  return b;
}

export function sanitizeNote(raw, spaceId) {
  if (!raw || !ID_RE.test(raw.id)) return null;
  const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).slice(0, 5000).map(sanitizeBlock).filter(Boolean);
  return {
    id: raw.id,
    title: str(raw.title, 200),
    titleAuto: !raw.title,
    autoTitle: '',
    autoBy: '',
    blocks,
    created: Number(raw.created) || Date.now(),
    updated: Number(raw.updated) || Date.now(),
    pinned: false,
    space: spaceId,
  };
}

const PROPS = new Set(['type', 'checked', 'indent', 'lang', 'media', 'name', 'width', 'table', 'chart']);
function sanitizeProps(props, b) {
  const out = {};
  for (const [k, v] of Object.entries(props || {})) {
    if (!PROPS.has(k)) continue;
    out[k] = v;
  }
  if ('type' in out && !TYPES[out.type]) delete out.type;
  // проверяем через ту же функцию, что и целый блок
  const probe = sanitizeBlock({ ...(b || {}), ...out, id: (b && b.id) || 'x', type: out.type || (b && b.type) || 'p' });
  if (!probe) return {};
  const res = {};
  for (const k of Object.keys(out)) if (k in probe) res[k] = probe[k];
  if ('type' in out) {
    // тип сменился — у блока появляются нужные поля
    for (const k of Object.keys(probe)) if (!(k in res) && k !== 'id' && k !== 'revs' && !(b && k in b)) res[k] = probe[k];
  }
  return res;
}

const TEXT_FIELDS = new Set(['html', 'caption', 'cells']);

// ───────── каналы связи ─────────
function nativeTransport(desktop) {
  const bus = createBus();
  desktop.listen('team:event', (ev) => bus.emit('event', ev.payload));
  return {
    kind: 'native',
    on: (fn) => bus.on('event', fn),
    listen: () => desktop.invoke('team_listen', { port: null }),
    unlisten: () => desktop.invoke('team_unlisten').catch(() => {}),
    connect: (address) => desktop.invoke('team_connect', { address }),
    send: (link, msg) => desktop.invoke('team_send', { link, data: JSON.stringify(msg) }),
    close: (link) => desktop.invoke('team_close', { link }).catch(() => {}),
  };
}

/** Превью: вкладки одного браузера, BroadcastChannel вместо сети. */
function previewTransport() {
  const bus = createBus();
  const tab = uid('tab');
  const links = new Map();         // свой номер → { tab, link, incoming }
  const waiting = new Map();
  let hosting = new Set(), seq = 0;
  let ch = null;
  try { ch = new BroadcastChannel('omni-team'); } catch (e) { ch = null; }
  const post = (m) => { if (ch) ch.postMessage({ ...m, from: tab }); };
  if (ch) ch.onmessage = (e) => {
    const m = e.data;
    if (!m || (m.to !== tab && m.to !== '*')) return;
    if (m.k === 'syn' && hosting.has(m.space)) {
      const id = ++seq;
      links.set(id, { tab: m.from, link: m.link, incoming: true });
      post({ k: 'ack', to: m.from, req: m.req, link: id });
      bus.emit('event', { kind: 'open', link: id, incoming: true, addr: 'вкладка браузера' });
    } else if (m.k === 'ack') {
      const w = waiting.get(m.req);
      if (!w) return;
      waiting.delete(m.req);
      clearTimeout(w.timer);
      links.set(w.link, { tab: m.from, link: m.link, incoming: false });
      w.resolve(w.link);
    } else if (m.k === 'msg') {
      const l = links.get(m.link);
      if (l) bus.emit('event', { kind: 'message', link: m.link, data: m.data, incoming: l.incoming });
    } else if (m.k === 'fin') {
      const l = links.get(m.link);
      if (!l) return;
      links.delete(m.link);
      bus.emit('event', { kind: 'close', link: m.link, incoming: l.incoming });
    }
  };
  window.addEventListener('pagehide', () => { for (const [, l] of links) post({ k: 'fin', to: l.tab, link: l.link }); });
  return {
    kind: 'preview',
    on: (fn) => bus.on('event', fn),
    listen(spaces) { hosting = new Set(spaces); return Promise.resolve({ port: 0, addresses: ['preview'] }); },
    unlisten() { hosting = new Set(); },
    host(spaces) { hosting = new Set(spaces); },
    connect(address) {
      const space = String(address).replace(/^preview:/, '').replace(/:\d+$/, '');
      return new Promise((resolve, reject) => {
        if (!ch) { reject(new Error('этот браузер не поддерживает связь между вкладками')); return; }
        const id = ++seq, req = uid('q');
        const timer = setTimeout(() => { waiting.delete(req); reject(new Error('владелец пространства не в сети — откройте его вкладку')); }, 2500);
        waiting.set(req, { resolve, link: id, timer });
        post({ k: 'syn', to: '*', space, link: id, req });
      });
    },
    send(link, msg) {
      const l = links.get(link);
      if (!l) return Promise.reject(new Error('соединение закрыто'));
      post({ k: 'msg', to: l.tab, link: l.link, data: JSON.stringify(msg) });
      return Promise.resolve();
    },
    close(link) {
      const l = links.get(link);
      if (!l) return Promise.resolve();
      links.delete(link);
      post({ k: 'fin', to: l.tab, link: l.link });
      setTimeout(() => bus.emit('event', { kind: 'close', link, incoming: l.incoming }), 0);
      return Promise.resolve();
    },
  };
}

// ───────── командная работа ─────────
export function createTeam({ store, desktop, toast = () => {} }) {
  const transport = desktop ? nativeTransport(desktop) : previewTransport();
  const bus = createBus();
  const meKey = 'notes.me' + (PROFILE ? '.' + PROFILE : '');
  let me = prefs.get(meKey, null);
  if (!me || !ID_RE.test(me.id || '')) { me = { id: uid('u'), name: '' }; prefs.set(meKey, me); }

  const rt = new Map();          // id пространства → { status, users, link, error, peer, retry, timer }
  const hosts = new Map();       // id пространства → владелец (authority)
  const incoming = new Map();    // канал → { space, peer } (у владельца)
  const memberLinks = new Map(); // канал → id пространства (у участника)
  const clients = new Map();     // id пространства → клиент (участник или сам владелец)
  let listenInfo = null, listening = null;

  const changed = (space, why) => bus.emit('change', { space, why });
  const spacesDoc = () => (store.doc('spaces', { list: [] }).list || []).filter((s) => s && ID_RE.test(s.id || ''));
  let spaces = [];
  const saveSpaces = () => store.setDoc('spaces', { list: spaces });
  const spaceOf = (id) => spaces.find((s) => s.id === id) || null;
  const runtime = (id) => { if (!rt.has(id)) rt.set(id, { status: 'offline', users: [], link: null, error: '', peer: '', retry: 0, timer: 0, unread: 0 }); return rt.get(id); };

  const chatOf = (id) => (store.doc('chat-' + id, { list: [] }).list || []);
  const setChat = (id, list) => store.setDoc('chat-' + id, { list: list.slice(-CHAT_KEEP) });

  // ───────── владелец пространства ─────────
  function createAuthority(space) {
    const history = new Map();     // 'заметка/блок/поле' → [{ rev, html }]
    const tombs = new Map();       // id заметки → Map(id блока → предыдущий блок)
    const peers = new Map();       // ключ участника → { user, color, note, key, offset, deliver }
    let usersTimer = 0;

    const notesOfSpace = () => store.all().filter((n) => n.space === space.id);
    const hist = (n, b, f) => `${n}/${b}/${f}`;
    function remember(noteId, blockId, field, rev, html) {
      const k = hist(noteId, blockId, field);
      const list = history.get(k) || [];
      list.push({ rev, html });
      if (list.length > 80) list.shift();
      history.set(k, list);
    }
    const recall = (noteId, blockId, field, rev) => ((history.get(hist(noteId, blockId, field)) || []).find((x) => x.rev === rev) || {}).html;

    function color() {
      const used = new Set([...peers.values()].map((p) => p.color));
      for (let i = 1; i <= COLORS; i++) if (!used.has(i)) return i;
      return (peers.size % COLORS) + 1;
    }

    const users = () => [...peers.entries()].map(([key, p]) => ({ peer: key, id: p.user.id, name: p.user.name, color: p.color, note: p.note || '', key: p.key || '', offset: p.offset || 0, host: key === 'local' }));
    function broadcast(msg, except = null) { for (const [k, p] of peers) if (k !== except) p.deliver(msg); }
    function pushUsers() {
      clearTimeout(usersTimer);
      usersTimer = setTimeout(() => broadcast({ t: 'users', users: users() }), 60);
    }

    function join(key, user, deliver) {
      // тот же человек переподключился — старое соединение больше не нужно
      for (const [k, p] of peers) if (p.user.id === user.id && k !== key && k !== 'local') { peers.delete(k); const link = Number(k.slice(1)); if (link) transport.close(link); }
      peers.set(key, { user: { id: user.id, name: str(user.name, 60) || 'Участник' }, color: key === 'local' ? 1 : color(), deliver });
      deliver({
        t: 'welcome', v: VERSION, you: key,
        space: { id: space.id, name: space.name, owner: me.name || 'Владелец' },
        notes: notesOfSpace(), chat: chatOf(space.id).slice(-200), users: users(),
      });
      pushUsers();
    }

    function leave(key) {
      if (!peers.delete(key)) return;
      pushUsers();
    }

    function resolveAfter(noteId, after) {
      const n = store.get(noteId);
      const t = tombs.get(noteId);
      let a = after;
      for (let i = 0; a && i < 1000 && indexOf(n, a) < 0; i++) {
        if (!t || !t.has(a)) return n.blocks.length ? n.blocks[n.blocks.length - 1].id : null;
        a = t.get(a);
      }
      return a || null;
    }

    function applyFrom(key, msg) {
      const n = store.get(msg.note);
      if (!n || n.space !== space.id) return;
      const op = msg.op || {};
      let out = null, structural = false;
      if (op.op === 'text') {
        const i = indexOf(n, op.id);
        const b = n.blocks[i];
        const field = str(op.field || 'html', 160);
        if (!b || !/^(html|caption|cell:[\w-]+:[\w-]+)$/.test(field)) return;
        if (!b.revs) b.revs = {};
        const cur = b.revs[field] || 0;
        let next = cleanText(b, field, op.html);
        if (op.base !== cur) {
          const base = recall(n.id, b.id, field, op.base);
          if (base != null) next = cleanText(b, field, merge3(base, getField(b, field), next));
        }
        setField(b, field, next);
        b.revs[field] = cur + 1;
        remember(n.id, b.id, field, cur + 1, next);
        out = { op: 'text', id: b.id, field, rev: cur + 1, html: next };
      } else if (op.op === 'insert') {
        const blk = sanitizeBlock(op.block);
        if (!blk || indexOf(n, blk.id) >= 0) return;
        blk.revs = {};
        const after = resolveAfter(n.id, op.after ? str(op.after, 64) : null);
        applyOp(n, { op: 'insert', block: blk, after });
        out = { op: 'insert', block: blk, after };
        structural = true;
      } else if (op.op === 'delete') {
        const i = indexOf(n, op.id);
        if (i < 0) return;
        if (!tombs.has(n.id)) tombs.set(n.id, new Map());
        tombs.get(n.id).set(op.id, i > 0 ? n.blocks[i - 1].id : null);
        applyOp(n, { op: 'delete', id: op.id });
        out = { op: 'delete', id: op.id };
        structural = true;
      } else if (op.op === 'move') {
        if (indexOf(n, op.id) < 0) return;
        const after = op.after ? resolveAfter(n.id, str(op.after, 64)) : null;
        applyOp(n, { op: 'move', id: op.id, after });
        out = { op: 'move', id: op.id, after };
        structural = true;
      } else if (op.op === 'set') {
        const b = n.blocks[indexOf(n, op.id)];
        if (!b) return;
        const props = sanitizeProps(op.props, b);
        if (!Object.keys(props).length) return;
        applyOp(n, { op: 'set', id: b.id, props });
        out = { op: 'set', id: b.id, props };
      } else if (op.op === 'title') {
        const title = str(op.title, 200);
        applyOp(n, { op: 'title', title });
        out = { op: 'title', title };
      }
      if (!out) return;
      n.updated = Date.now();
      store.put(n);
      broadcast({ t: 'op', note: n.id, from: key, seq: msg.seq, op: out, order: structural ? n.blocks.map((b) => b.id) : undefined });
    }

    function receive(key, msg) {
      const peer = peers.get(key);
      if (!peer) return;
      switch (msg.t) {
        case 'op': applyFrom(key, msg); break;
        case 'note-new': {
          const n = sanitizeNote(msg.note, space.id);
          if (!n || store.get(n.id)) return;
          n.created = n.updated = Date.now();
          for (const b of n.blocks) b.revs = {};
          store.put(n);
          broadcast({ t: 'note-new', note: n, from: key });
          break;
        }
        case 'note-del': {
          const n = store.get(str(msg.id, 64));
          if (!n || n.space !== space.id) return;
          store.remove([n.id]).catch(() => {});
          broadcast({ t: 'note-del', id: n.id, from: key, by: peer.user.name });
          break;
        }
        case 'chat': {
          const text = str(msg.text, 4000).trim();
          if (!text) return;
          const m = { id: uid('m'), user: peer.user, text, at: Date.now() };
          const list = chatOf(space.id);
          list.push(m);
          setChat(space.id, list);
          broadcast({ t: 'chat', msg: m });
          break;
        }
        case 'presence':
          peer.note = str(msg.note, 64);
          peer.key = str(msg.key, 200);
          peer.offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
          pushUsers();
          break;
        case 'media': {
          if (!MEDIA_RE.test(msg.id || '') || typeof msg.data !== 'string' || msg.data.length > MAX_MEDIA * 1.4) return;
          const bytes = b64ToBytes(msg.data);
          store.putMedia(bytes, { ext: msg.id.split('.').pop(), id: msg.id })
            .then(() => { broadcast({ t: 'media', id: msg.id, data: msg.data }, key); bus.emit('media', msg.id); })
            .catch(() => {});
          break;
        }
        case 'media-get':
          for (const id of (Array.isArray(msg.ids) ? msg.ids : []).slice(0, 200)) {
            if (!MEDIA_RE.test(id)) continue;
            store.mediaBytes(id).then((bytes) => peer.deliver({ t: 'media', id, data: bytesToB64(bytes) })).catch(() => {});
          }
          break;
        case 'get-note': {
          const n = store.get(str(msg.id, 64));
          if (n && n.space === space.id) peer.deliver({ t: 'note', note: n });
          break;
        }
        default:
      }
    }

    return {
      space,
      join, leave, receive, users,
      /** Переименование пространства — сообщить участникам. */
      rename(name) { space.name = name; broadcast({ t: 'space', space: { id: space.id, name } }); },
      close() { broadcast({ t: 'closed' }); for (const [k] of peers) if (k !== 'local') { const link = Number(k.slice(1)); if (link) transport.close(link); } peers.clear(); },
      hasPeer: (key) => peers.has(key),
    };
  }

  // ───────── клиент пространства (участник или сам владелец) ─────────
  function createClient(space, send) {
    const c = {
      space, send,
      peer: '',
      syncs: new Map(),          // id заметки → синхронизация открытой заметки
      ready: false,
    };

    /** Правка от владельца — в копию заметки (у владельца копия и есть хранилище). */
    function toCache(msg) {
      if (space.role === 'host') return;
      const n = store.get(msg.note);
      if (!n || n.space !== space.id) { send({ t: 'get-note', id: msg.note }); return; }
      const op = msg.op;
      if (op.op === 'text') {
        const b = n.blocks[indexOf(n, op.id)];
        if (!b) return;
        setField(b, op.field, cleanText(b, op.field, op.html));
        if (!b.revs) b.revs = {};
        b.revs[op.field] = op.rev;
      } else if (op.op === 'insert') {
        const blk = sanitizeBlock(op.block);
        if (blk) applyOp(n, { op: 'insert', block: blk, after: op.after });
      } else if (op.op === 'set') {
        const b = n.blocks[indexOf(n, op.id)];
        if (b) applyOp(n, { op: 'set', id: op.id, props: sanitizeProps(op.props, b) });
      } else applyOp(n, op);
      if (msg.order) {
        const pos = new Map(msg.order.map((id, i) => [id, i]));
        n.blocks.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
      }
      n.updated = Date.now();
      store.put(n);
    }

    function wantMedia(notes) {
      const ids = new Set();
      for (const n of notes) for (const b of n.blocks || []) if (b.type === 'image' && MEDIA_RE.test(b.media || '')) ids.add(b.media);
      if (!ids.size || space.role === 'host') return;
      store.missingMedia([...ids]).then((miss) => { if (miss.length) send({ t: 'media-get', ids: miss }); }).catch(() => {});
    }

    c.onMessage = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const r = runtime(space.id);
      switch (msg.t) {
        case 'welcome': {
          c.peer = str(msg.you, 40);
          c.ready = true;
          r.status = space.role === 'host' ? 'host' : 'online';
          r.error = '';
          r.retry = 0;
          if (space.role !== 'host') {
            if (msg.space && msg.space.name) { space.name = str(msg.space.name, 80); space.owner = str(msg.space.owner, 60); saveSpaces(); }
            const fresh = (Array.isArray(msg.notes) ? msg.notes : []).map((x) => sanitizeNote(x, space.id)).filter(Boolean);
            for (const x of fresh) {
              // ревизии полей нужны для слияния правок
              const raw = msg.notes.find((y) => y && y.id === x.id);
              x.blocks.forEach((b, i) => { const rb = raw && raw.blocks && raw.blocks[i]; if (rb && rb.revs) b.revs = sanitizeBlock(rb).revs || {}; });
            }
            const keep = new Set(fresh.map((x) => x.id));
            const stale = store.all().filter((x) => x.space === space.id && !keep.has(x.id)).map((x) => x.id);
            if (stale.length) store.remove(stale).catch(() => {});
            for (const x of fresh) { const old = store.get(x.id); if (old) Object.assign(old, x); store.put(old || x, { quiet: true }); }
            setChat(space.id, (Array.isArray(msg.chat) ? msg.chat : []).map(cleanMsg).filter(Boolean));
            wantMedia(fresh);
          }
          r.users = cleanUsers(msg.users);
          for (const s of c.syncs.values()) s.resync();
          changed(space.id, 'welcome');
          break;
        }
        case 'deny':
          r.status = 'denied';
          r.error = str(msg.reason, 200) || 'владелец не пустил в пространство';
          changed(space.id, 'status');
          toast(`«${space.name}»: ${r.error}`);
          break;
        case 'op': {
          if (!msg.op || typeof msg.op !== 'object') return;
          toCache(msg);
          const s = c.syncs.get(msg.note);
          if (s) s.onOp(msg);
          if (msg.op.op === 'insert' && msg.op.block && msg.op.block.type === 'image') wantMedia([{ blocks: [msg.op.block] }]);
          if (msg.op.op === 'set' && msg.op.props && msg.op.props.media) wantMedia([{ blocks: [{ type: 'image', media: msg.op.props.media }] }]);
          bus.emit('notes', { space: space.id, id: msg.note, from: msg.from });
          break;
        }
        case 'note-new': {
          const n = sanitizeNote(msg.note, space.id);
          if (!n) return;
          if (space.role !== 'host' && !store.get(n.id)) store.put(n);
          wantMedia([n]);
          bus.emit('notes', { space: space.id, id: n.id, created: true, from: msg.from });
          break;
        }
        case 'note-del': {
          const id = str(msg.id, 64);
          if (space.role !== 'host' && store.get(id)) store.remove([id]).catch(() => {});
          const s = c.syncs.get(id);
          if (s) s.gone(msg.from === c.peer ? '' : str(msg.by, 60));
          bus.emit('notes', { space: space.id, id, removed: true, from: msg.from });
          break;
        }
        case 'note': {
          const n = sanitizeNote(msg.note, space.id);
          if (!n) return;
          (msg.note.blocks || []).forEach((rb, i) => { if (n.blocks[i] && rb && rb.revs) n.blocks[i].revs = sanitizeBlock(rb).revs || {}; });
          if (space.role !== 'host') { const old = store.get(n.id); if (old) Object.assign(old, n); store.put(old || n); }
          const s = c.syncs.get(n.id);
          if (s) s.resync();
          bus.emit('notes', { space: space.id, id: n.id });
          break;
        }
        case 'chat': {
          const m = cleanMsg(msg.msg);
          if (!m) return;
          if (space.role !== 'host') { const list = chatOf(space.id); list.push(m); setChat(space.id, list); }
          if (m.user.id !== me.id) r.unread++;
          bus.emit('chat', { space: space.id, msg: m });
          break;
        }
        case 'users':
          r.users = cleanUsers(msg.users);
          for (const s of c.syncs.values()) s.peers();
          changed(space.id, 'users');
          break;
        case 'media': {
          if (!MEDIA_RE.test(msg.id || '') || typeof msg.data !== 'string' || space.role === 'host') return;
          store.putMedia(b64ToBytes(msg.data), { ext: msg.id.split('.').pop(), id: msg.id })
            .then(() => bus.emit('media', msg.id)).catch(() => {});
          break;
        }
        case 'space':
          if (msg.space && msg.space.name) { space.name = str(msg.space.name, 80); saveSpaces(); changed(space.id, 'rename'); }
          break;
        case 'closed':
          r.status = 'closed';
          r.error = 'владелец закрыл пространство';
          changed(space.id, 'status');
          toast(`Владелец закрыл пространство «${space.name}» — заметки остались у вас для чтения`);
          break;
        default:
      }
    };
    return c;
  }

  function cleanUsers(list) {
    return (Array.isArray(list) ? list : []).slice(0, 64).map((u) => ({
      peer: str(u.peer, 40), id: str(u.id, 64), name: str(u.name, 60) || 'Участник',
      color: Math.max(1, Math.min(COLORS, Math.floor(Number(u.color) || 1))),
      note: str(u.note, 64), key: str(u.key, 200), offset: Math.max(0, Math.floor(Number(u.offset) || 0)), host: !!u.host,
    }));
  }
  function cleanMsg(m) {
    if (!m || typeof m !== 'object' || !m.user) return null;
    const text = str(m.text, 4000).trim();
    if (!text) return null;
    return { id: str(m.id, 64) || uid('m'), user: { id: str(m.user.id, 64), name: str(m.user.name, 60) || 'Участник' }, text, at: Number(m.at) || Date.now() };
  }

  // ───────── синхронизация открытой заметки ─────────
  /**
   * Связать редактор с пространством. Редактор работает с копией заметки; правки уходят
   * владельцу, ответы и чужие правки возвращаются через onOp.
   */
  function bindNote(client, noteId, editor, { onGone } = {}) {
    const texts = new Map();         // 'блок/поле' → { rev, base, inflight, dirty }
    const pending = [];              // свои правки структуры, ещё не подтверждённые владельцем
    let seq = Math.floor(Math.random() * 1e6), presenceTimer = 0, lastPresence = null, closed = false;
    const note = () => editor.note;

    // состояние каждого текстового поля: ревизия и текст, подтверждённые владельцем,
    // и своя правка «в пути». Берётся из копии в редакторе на момент открытия — она совпадает
    // с последним, что прислал владелец.
    function fieldsOf(b) {
      const out = [];
      if (TEXTUAL.has(b.type)) out.push('html');
      if (b.type === 'image') out.push('caption');
      if (b.type === 'table' && b.table) for (const r of b.table.rows) for (const col of b.table.cols) out.push(`cell:${r}:${col}`);
      return out;
    }
    function initStates() {
      texts.clear();
      for (const b of note().blocks) for (const f of fieldsOf(b)) texts.set(`${b.id}/${f}`, { rev: (b.revs && b.revs[f]) || 0, base: getField(b, f), inflight: null });
    }
    function state(id, field) {
      const k = `${id}/${field}`;
      let s = texts.get(k);
      if (!s) {
        // поле появилось позже (новая строка таблицы и т. п.) — у владельца оно ещё пустое
        const b = note().blocks[indexOf(note(), id)];
        s = { rev: (b && b.revs && b.revs[field]) || 0, base: '', inflight: null };
        texts.set(k, s);
      }
      return s;
    }

    function sendText(id, field) {
      const s = state(id, field);
      if (s.inflight) return;
      const html = editor.getText(id, field);
      if (html === s.base) return;
      const n = ++seq;
      s.inflight = { html, seq: n };
      client.send({ t: 'op', note: noteId, seq: n, op: { op: 'text', id, field, base: s.rev, html } });
    }

    function sendStruct(op) {
      const n = ++seq;
      pending.push(n);
      client.send({ t: 'op', note: noteId, seq: n, op });
    }

    function shareMedia(name) {
      if (client.space.role === 'host' || !MEDIA_RE.test(name || '')) return;
      store.mediaBytes(name).then((bytes) => {
        if (bytes.length <= MAX_MEDIA) client.send({ t: 'media', id: name, data: bytesToB64(bytes) });
        else toast('Картинка больше 30 МБ — участники её не увидят');
      }).catch(() => {});
    }

    /** Свои правки из редактора. */
    function local(ops) {
      if (closed) return;
      for (const op of ops) {
        if (op.op === 'text') { sendText(op.id, op.field || 'html'); continue; }
        if (op.op === 'set') {
          const props = {}, textual = [];
          for (const [k, v] of Object.entries(op.props || {})) { if (TEXT_FIELDS.has(k)) textual.push(k); else props[k] = v; }
          if (props.media) shareMedia(props.media);
          if (Object.keys(props).length) sendStruct({ op: 'set', id: op.id, props });
          for (const k of textual) if (k !== 'cells') sendText(op.id, k);
          continue;
        }
        if (op.op === 'insert') {
          const b = clone(op.block);
          delete b.revs;
          if (b.type === 'image' && b.media) shareMedia(b.media);
          sendStruct({ op: 'insert', block: b, after: op.after || null });
          for (const f of ['html', 'caption']) if (f in b) texts.set(`${b.id}/${f}`, { rev: 0, base: getField(b, f), inflight: null });
          for (const k of Object.keys(b.cells || {})) texts.set(`${b.id}/cell:${k}`, { rev: 0, base: b.cells[k], inflight: null });
          continue;
        }
        if (op.op === 'delete') { for (const k of [...texts.keys()]) if (k.startsWith(op.id + '/')) texts.delete(k); }
        sendStruct(op);
      }
    }

    /** Правка от владельца (своя — как подтверждение, чужая — применяем). */
    function onOp(msg) {
      if (closed) return;
      const op = msg.op;
      const mine = msg.from === client.peer;
      if (op.op === 'text') {
        const field = op.field || 'html';
        const s = state(op.id, field);
        const html = cleanText(note().blocks[indexOf(note(), op.id)], field, op.html);
        if (mine && s.inflight && s.inflight.seq === msg.seq) {
          const cur = editor.getText(op.id, field);
          const next = cur === s.inflight.html ? html : merge3(s.inflight.html, html, cur);
          s.rev = op.rev; s.base = html; s.inflight = null;
          if (next !== cur) editor.apply([{ op: 'text', id: op.id, field, html: next }]);
          if (next !== html) sendText(op.id, field);
          return;
        }
        if (s.inflight) return;          // ответ на свою правку уже учтёт эту
        const cur = editor.getText(op.id, field);
        const next = cur === s.base ? html : merge3(s.base, html, cur);
        s.rev = op.rev; s.base = html;
        if (next !== cur) editor.apply([{ op: 'text', id: op.id, field, html: next }]);
        if (next !== html) sendText(op.id, field);
        return;
      }
      if (mine) {
        const i = pending.indexOf(msg.seq);
        if (i >= 0) pending.splice(i, 1);
      } else {
        let o = op;
        if (op.op === 'insert') {
          const blk = sanitizeBlock(op.block);
          if (!blk) return;
          o = { op: 'insert', block: blk, after: op.after };
          for (const f of ['html', 'caption']) if (f in blk) texts.set(`${blk.id}/${f}`, { rev: 0, base: getField(blk, f), inflight: null });
        } else if (op.op === 'set') {
          const b = note().blocks[indexOf(note(), op.id)];
          if (!b) return;
          o = { op: 'set', id: op.id, props: sanitizeProps(op.props, b) };
        } else if (op.op === 'delete') {
          for (const k of [...texts.keys()]) if (k.startsWith(op.id + '/')) texts.delete(k);
        }
        editor.apply([o]);
      }
      if (msg.order && !pending.length) {
        const local = note().blocks.map((b) => b.id);
        const same = local.length === msg.order.length && local.every((id, i) => id === msg.order[i]);
        if (!same) {
          if (msg.order.every((id) => indexOf(note(), id) >= 0) && local.every((id) => msg.order.includes(id))) editor.reorder(msg.order);
          else client.send({ t: 'get-note', id: noteId });
        }
      }
    }

    /** Заметка пришла целиком (вход в пространство, восстановление связи). */
    function resync() {
      if (closed) return;
      const src = store.get(noteId);
      if (!src) return;
      const fresh = clone(src);
      const n = editor.note;
      n.title = fresh.title;
      n.titleAuto = fresh.titleAuto;
      n.blocks = fresh.blocks;
      initStates();
      pending.length = 0;
      editor.rerender();
      peers();
    }

    function peers() {
      const r = runtime(client.space.id);
      editor.setPeers(r.users.filter((u) => u.note === noteId && u.id !== me.id && u.key).map((u) => ({ name: u.name, color: u.color, key: u.key, offset: u.offset })));
    }

    function caret(pos) {
      lastPresence = pos;
      if (presenceTimer) return;
      presenceTimer = setTimeout(() => {
        presenceTimer = 0;
        if (closed) return;
        const p = lastPresence;
        client.send({ t: 'presence', note: noteId, key: p ? p.key : '', offset: p ? p.offset : 0 });
      }, 120);
    }

    initStates();
    client.syncs.set(noteId, { onOp, resync, peers, gone: (by) => { if (onGone) onGone(by); } });
    client.send({ t: 'presence', note: noteId, key: '', offset: 0 });
    peers();

    return {
      local, caret,
      close() {
        closed = true;
        clearTimeout(presenceTimer);
        client.syncs.delete(noteId);
        client.send({ t: 'presence', note: '', key: '', offset: 0 });
      },
    };
  }

  // ───────── соединения ─────────
  transport.on((ev) => {
    if (!ev) return;
    if (ev.incoming) onIncoming(ev);
    else onMember(ev);
  });

  function onIncoming(ev) {
    if (ev.kind === 'open') { incoming.set(ev.link, { space: null, peer: 'l' + ev.link, at: Date.now() }); return; }
    const inc = incoming.get(ev.link);
    if (ev.kind === 'close') {
      incoming.delete(ev.link);
      if (inc && inc.space) { const h = hosts.get(inc.space); if (h) h.leave(inc.peer); }
      return;
    }
    if (ev.kind !== 'message' || !inc) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { msg = null; }
    const valid = !!msg && typeof msg === 'object';
    const deliver = (m) => transport.send(ev.link, m).catch(() => {});
    if (!inc.space) {
      // до входа по приглашению принимаем только «hello»: чужое подключение сразу закрываем,
      // чтобы оно не держало канал и не присылало данные без проверки
      if (!valid || msg.t !== 'hello') { transport.close(ev.link); return; }
      const h = hosts.get(str(msg.space, 64));
      if (!h || msg.token !== h.space.token) {
        deliver({ t: 'deny', reason: h ? 'код приглашения устарел — попросите новое приглашение' : 'такого пространства на этом компьютере нет' });
        setTimeout(() => transport.close(ev.link), 300);
        return;
      }
      const user = msg.user || {};
      if (!ID_RE.test(user.id || '')) { transport.close(ev.link); return; }
      inc.space = h.space.id;
      h.join(inc.peer, { id: user.id, name: user.name }, deliver);
      return;
    }
    const h = hosts.get(inc.space);
    if (h && valid) h.receive(inc.peer, msg);
  }

  function onMember(ev) {
    const id = memberLinks.get(ev.link);
    if (!id) return;
    const space = spaceOf(id);
    const r = runtime(id);
    if (ev.kind === 'close') {
      memberLinks.delete(ev.link);
      if (r.link === ev.link) r.link = null;
      const c = clients.get(id);
      if (c) c.ready = false;
      if (r.status !== 'denied' && r.status !== 'closed') r.status = 'offline';
      changed(id, 'status');
      if (space && r.status === 'offline') scheduleReconnect(space);
      return;
    }
    if (ev.kind !== 'message') return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    const c = clients.get(id);
    if (c) c.onMessage(msg);
  }

  async function ensureListening() {
    if (listenInfo) return listenInfo;
    if (!listening) {
      listening = transport.listen([...hosts.keys()]).then((info) => { listenInfo = info; return info; }).finally(() => { listening = null; });
    }
    return listening;
  }

  function startHost(space) {
    if (hosts.has(space.id)) return hosts.get(space.id);
    const h = createAuthority(space);
    hosts.set(space.id, h);
    if (transport.host) transport.host([...hosts.keys()]);
    const r = runtime(space.id);
    r.status = 'starting';
    // сам владелец — тоже участник: правки идут через тот же путь, что у всех
    const client = createClient(space, (msg) => queueMicrotask(() => h.receive('local', msg)));
    clients.set(space.id, client);
    h.join('local', { id: me.id, name: me.name || 'Владелец' }, (msg) => queueMicrotask(() => client.onMessage(msg)));
    ensureListening().then(() => { r.status = 'host'; r.error = ''; changed(space.id, 'status'); })
      .catch((e) => { r.status = 'host'; r.error = `другие не смогут подключиться: ${(e && e.message) || e}`; changed(space.id, 'status'); });
    return h;
  }

  function scheduleReconnect(space) {
    const r = runtime(space.id);
    clearTimeout(r.timer);
    if (!spaceOf(space.id) || space.role !== 'member') return;
    const delay = [3000, 6000, 15000, 30000, 60000][Math.min(r.retry, 4)];
    r.retry++;
    r.timer = setTimeout(() => connect(space, { quiet: true }), delay);
  }

  async function connect(space, { quiet = false, address = '' } = {}) {
    const r = runtime(space.id);
    if (r.status === 'connecting' || (r.link && r.status === 'online')) return;
    clearTimeout(r.timer);
    r.status = 'connecting';
    r.error = '';
    changed(space.id, 'status');
    const list = [address, space.address, ...(space.addresses || [])].filter(Boolean);
    const uniq = [...new Set(list)];
    let lastErr = null;
    for (const a of uniq) {
      const full = transport.kind === 'preview' ? `preview:${space.id}` : (/:\d+$/.test(a) || a.startsWith('[') ? a : `${a}:${space.port || 47800}`);
      try {
        const link = await transport.connect(full);
        if (!spaceOf(space.id)) { transport.close(link); return; }
        memberLinks.set(link, space.id);
        r.link = link;
        if (a !== space.address) { space.address = a; saveSpaces(); }
        let client = clients.get(space.id);
        if (!client) { client = createClient(space, (msg) => { if (r.link) transport.send(r.link, msg).catch(() => {}); }); clients.set(space.id, client); }
        transport.send(link, { t: 'hello', v: VERSION, space: space.id, token: space.token, user: { id: me.id, name: me.name || 'Участник' } }).catch(() => {});
        // приветствие должно прийти быстро; иначе считаем, что не вышло
        setTimeout(() => {
          if (r.link !== link || r.status !== 'connecting') return;
          transport.close(link);
          memberLinks.delete(link);
          r.link = null;
          r.status = 'offline';
          r.error = 'владелец не ответил — проверьте, что у него открыто приложение';
          changed(space.id, 'status');
          scheduleReconnect(space);
        }, 9000);
        return;
      } catch (e) {
        lastErr = e;
        if (transport.kind === 'preview') break;
      }
    }
    r.status = 'offline';
    r.error = String((lastErr && (lastErr.message || lastErr)) || 'не удалось подключиться');
    changed(space.id, 'status');
    if (!quiet) toast(`«${space.name}»: ${r.error}`);
    scheduleReconnect(space);
  }

  // ───────── снаружи ─────────
  const api = {
    on: (fn) => bus.on('change', fn),
    onNotes: (fn) => bus.on('notes', fn),
    onChat: (fn) => bus.on('chat', fn),
    onMedia: (fn) => bus.on('media', fn),
    get me() { return me; },
    get native() { return transport.kind === 'native'; },
    setName(name) { me = { ...me, name: str(name, 60).trim() }; prefs.set(meKey, me); },

    /** Загрузить список пространств и включить их: свои — принимать подключения, чужие — подключиться. */
    start() {
      spaces = spacesDoc();
      for (const s of spaces) {
        if (s.role === 'host') startHost(s);
        else connect(s, { quiet: true });
      }
      changed(null, 'load');
    },

    get spaces() { return spaces; },
    space: spaceOf,
    status: (id) => runtime(id).status,
    error: (id) => runtime(id).error,
    users: (id) => runtime(id).users,
    unread: (id) => runtime(id).unread,
    markRead(id) { const r = runtime(id); if (r.unread) { r.unread = 0; changed(id, 'read'); } },
    /** Можно ли править заметки пространства прямо сейчас. */
    canEdit(id) { const s = spaceOf(id); const c = clients.get(id); return !!s && !!c && c.ready && ['host', 'online'].includes(runtime(id).status); },
    notesOf: (id) => store.all().filter((n) => n.space === id),
    chat: (id) => chatOf(id),

    /** Новое пространство на этом компьютере. */
    create(name) {
      const s = { id: uid('s'), name: str(name, 80).trim() || 'Командное пространство', role: 'host', token: randomToken(), created: Date.now() };
      spaces.push(s);
      saveSpaces();
      startHost(s);
      changed(s.id, 'create');
      return s;
    },

    /** Приглашение в своё пространство. → Promise<{ code, addresses, port }> */
    async invite(id) {
      const s = spaceOf(id);
      if (!s || s.role !== 'host') throw new Error('приглашать может только владелец пространства');
      const info = await ensureListening();
      const addresses = info.addresses && info.addresses.length ? info.addresses : ['127.0.0.1'];
      return { code: encodeInvite({ space: s.id, token: s.token, addresses, port: info.port, name: s.name, owner: me.name }), addresses, port: info.port };
    },

    /** Новый секрет: старые приглашения перестают работать. */
    resetInvite(id) {
      const s = spaceOf(id);
      if (!s || s.role !== 'host') return;
      s.token = randomToken();
      saveSpaces();
    },

    /** Войти по приглашению. address — свой адрес владельца (если адреса из приглашения не подходят). */
    async join(code, { address = '' } = {}) {
      const inv = decodeInvite(code);
      if (!inv) throw new Error('это не код приглашения OmniArchive — он начинается с «OMNI-»');
      if (spaceOf(inv.space)) {
        const s = spaceOf(inv.space);
        if (s.role === 'host') throw new Error('это ваше собственное пространство');
        s.token = inv.token; s.addresses = inv.addresses; s.port = inv.port;
        saveSpaces();
        connect(s, { address });
        return s;
      }
      const s = { id: inv.space, name: inv.name, owner: inv.owner, role: 'member', token: inv.token, addresses: inv.addresses, address: '', port: inv.port, joined: Date.now() };
      spaces.push(s);
      saveSpaces();
      changed(s.id, 'join');
      connect(s, { address });
      return s;
    },

    reconnect(id, address = '') { const s = spaceOf(id); if (s && s.role === 'member') { runtime(id).retry = 0; connect(s, { address }); } },

    rename(id, name) {
      const s = spaceOf(id);
      if (!s || s.role !== 'host') return;
      const h = hosts.get(id);
      if (h) h.rename(str(name, 80).trim() || s.name); else s.name = str(name, 80).trim() || s.name;
      saveSpaces();
      changed(id, 'rename');
    },

    /** Выйти из чужого пространства (копия заметок удаляется). */
    async leave(id) {
      const s = spaceOf(id);
      if (!s || s.role !== 'member') return;
      const r = runtime(id);
      clearTimeout(r.timer);
      if (r.link) transport.close(r.link);
      spaces = spaces.filter((x) => x.id !== id);
      saveSpaces();
      clients.delete(id);
      rt.delete(id);
      await store.remove(store.all().filter((n) => n.space === id).map((n) => n.id)).catch(() => {});
      store.setDoc('chat-' + id, null);
      changed(id, 'leave');
    },

    /** Закрыть своё пространство: участники отключаются, общие заметки становятся вашими личными. */
    close(id) {
      const s = spaceOf(id);
      if (!s || s.role !== 'host') return;
      const h = hosts.get(id);
      if (h) h.close();
      hosts.delete(id);
      clients.delete(id);
      if (transport.host) transport.host([...hosts.keys()]);
      for (const n of store.all().filter((x) => x.space === id)) { n.space = null; for (const b of n.blocks) delete b.revs; store.put(n); }
      spaces = spaces.filter((x) => x.id !== id);
      saveSpaces();
      store.setDoc('chat-' + id, null);
      rt.delete(id);
      if (!hosts.size && listenInfo) { transport.unlisten(); listenInfo = null; }
      changed(id, 'close');
    },

    /** Новая общая заметка. → копия для редактора. */
    createNote(id, extra = {}) {
      const c = clients.get(id);
      if (!c || !api.canEdit(id)) throw new Error('пространство не в сети — новую заметку создать нельзя');
      const n = newNote({ ...extra, space: id });
      c.send({ t: 'note-new', note: n });
      return n;
    },

    deleteNote(id, noteId) {
      const c = clients.get(id);
      if (!c || !api.canEdit(id)) throw new Error('пространство не в сети — удалить заметку нельзя');
      c.send({ t: 'note-del', id: noteId });
    },

    /** Связать открытую заметку пространства с редактором. → { local(ops), caret(pos), close() } */
    bind(id, noteId, editor, opts) {
      const c = clients.get(id);
      if (!c) return { local() {}, caret() {}, close() {} };
      return bindNote(c, noteId, editor, opts);
    },

    sendChat(id, text) {
      const c = clients.get(id);
      const t = str(text, 4000).trim();
      if (!t) return false;
      if (!c || !api.canEdit(id)) { toast('Пространство не в сети — сообщение не отправлено'); return false; }
      c.send({ t: 'chat', text: t });
      return true;
    },
  };
  return api;
}
