/* OmniArchive · Заметки — окна командной работы и панель чата пространства:
 * «Новое пространство», «Пригласить» (код и адреса), «Войти по приглашению», участники и чат.
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog } from '../../shell/ui.js';

const tf = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const STATUS = {
  host: { label: 'Вы владелец', dot: 'on' },
  starting: { label: 'Запуск…', dot: 'wait' },
  online: { label: 'В сети', dot: 'on' },
  connecting: { label: 'Подключение…', dot: 'wait' },
  offline: { label: 'Нет связи', dot: 'off' },
  denied: { label: 'Нет доступа', dot: 'off' },
  closed: { label: 'Закрыто владельцем', dot: 'off' },
};

/** Кружок участника: первая буква имени на цвете участника. */
export function avatar(u, cls = '') {
  const letter = esc(((u.name || '?').trim()[0] || '?').toUpperCase());
  return `<span class="nt-avatar ${cls}" style="--peer: var(--peer-${u.color || 1})" data-tip="${esc(u.name)}${u.host ? ' · владелец' : ''}">${letter}</span>`;
}

function field(label, attrs, hint = '') {
  return `<label class="nb-field"><span>${label}${hint ? ` <em>${hint}</em>` : ''}</span><input class="nb-input" ${attrs}></label>`;
}

/** Новое пространство. → Promise<{ name, me } | null> */
export function createSpaceDialog(team) {
  return new Promise((resolve) => {
    let result = null;
    const body = html('<div class="nb-term-form">' +
      field('Название пространства', 'data-f="name" maxlength="80" placeholder="Например, «Проект с другом»"') +
      field('Ваше имя', 'data-f="me" maxlength="60" placeholder="Как вас увидят участники"') +
      '<p class="nt-dlg-note">Пространство хранится на этом компьютере. Участники подключаются по коду приглашения — в локальной сети или через VPN, пока у вас открыто приложение.</p></div>');
    const foot = html('<div><button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button><button type="button" class="btn btn-primary" data-a="ok">Создать</button></div>');
    const $ = (f) => body.querySelector(`[data-f="${f}"]`);
    $('me').value = team.me.name || '';
    const dlg = openDialog({ title: 'Новое командное пространство', subtitle: 'Общие заметки и чат, которые можно править вместе в реальном времени', body, footer: foot, width: 520, className: 'modal-term', onClose: () => resolve(result) });
    const ok = () => {
      const name = $('name').value.trim(), me = $('me').value.trim();
      if (!name) { $('name').focus(); return; }
      if (!me) { $('me').focus(); return; }
      result = { name, me };
      dlg.close();
    };
    foot.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; if (b.dataset.a === 'ok') ok(); else dlg.close(); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    setTimeout(() => $('name').focus(), 30);
  });
}

/** Войти по приглашению. → Promise<{ code, me, address } | null> */
export function joinDialog(team, { code = '' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const body = html('<div class="nb-term-form">' +
      '<label class="nb-field"><span>Код приглашения</span><textarea class="nb-input nt-code" data-f="code" rows="3" spellcheck="false" placeholder="OMNI-…"></textarea></label>' +
      field('Ваше имя', 'data-f="me" maxlength="60" placeholder="Как вас увидят участники"') +
      '<details class="nt-more"><summary>Адрес владельца вручную</summary>' +
      field('Адрес', 'data-f="address" maxlength="120" spellcheck="false" placeholder="например, 100.64.12.7 или 192.168.1.20:47800"', 'если адреса из приглашения не подходят') +
      '</details><p class="nb-form-note" hidden></p></div>');
    const foot = html('<div><button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button><button type="button" class="btn btn-primary" data-a="ok">Подключиться</button></div>');
    const $ = (f) => body.querySelector(`[data-f="${f}"]`);
    $('code').value = code;
    $('me').value = team.me.name || '';
    const note = body.querySelector('.nb-form-note');
    const dlg = openDialog({ title: 'Войти в командное пространство', subtitle: 'Вставьте код, который прислал владелец пространства', body, footer: foot, width: 540, className: 'modal-term', onClose: () => resolve(result) });
    const ok = () => {
      const c = $('code').value.trim(), me = $('me').value.trim();
      if (!/OMNI-[A-Za-z0-9_-]{20,}/.test(c)) { note.hidden = false; note.textContent = 'Код приглашения начинается с «OMNI-» — скопируйте его целиком'; $('code').focus(); return; }
      if (!me) { $('me').focus(); return; }
      result = { code: c, me, address: $('address').value.trim() };
      dlg.close();
    };
    foot.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; if (b.dataset.a === 'ok') ok(); else dlg.close(); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); } });
    setTimeout(() => (code ? $('me') : $('code')).focus(), 30);
  });
}

/** Приглашение в своё пространство: код, адреса, подсказки по сети. */
export async function inviteDialog(team, spaceId, toast) {
  const space = team.space(spaceId);
  if (!space) return;
  const body = html('<div class="nt-invite"><div class="nt-invite-wait"><span class="spinner"></span>Готовим приглашение…</div></div>');
  const foot = html('<div><button type="button" class="btn btn-quiet" data-a="reset" data-tip="Старые коды перестанут работать">Новый код</button><span class="nb-foot-gap"></span>' +
    `<button type="button" class="btn btn-primary" data-a="copy">${icon('copy')}Копировать код</button></div>`);
  const dlg = openDialog({ title: `Пригласить в «${space.name}»`, subtitle: 'Отправьте код тому, с кем хотите работать вместе', body, footer: foot, width: 580, className: 'modal-term' });
  let code = '';
  async function fill() {
    try {
      const inv = await team.invite(spaceId);
      code = inv.code;
      const preview = !team.native;
      body.innerHTML =
        '<label class="nb-field"><span>Код приглашения</span><textarea class="nb-input nt-code" rows="3" readonly spellcheck="false"></textarea></label>' +
        (preview
          ? '<p class="nt-dlg-note">Это превью в браузере: откройте вторую вкладку с адресом <b>?profile=friend#/notes</b> и войдите по этому коду. В приложении код работает между компьютерами.</p>'
          : `<div class="nt-addr"><span>Адреса этого компьютера</span>${inv.addresses.map((a) => `<code>${esc(a)}:${inv.port}</code>`).join('')}</div>` +
            '<ul class="nt-tips"><li>В одной сети (Wi-Fi, офис) — просто отправьте код.</li>' +
            '<li>Через интернет — включите на обоих компьютерах VPN для локальной сети (Tailscale, ZeroTier, Radmin VPN) или пробросьте порт ' + inv.port + ' на роутере.</li>' +
            '<li>Windows может спросить, разрешить ли OmniArchive доступ к сети, — разрешите для частных сетей.</li>' +
            '<li>Подключиться можно, пока у вас открыто приложение. Данные идут напрямую между компьютерами.</li></ul>');
      body.querySelector('textarea').value = code;
    } catch (e) {
      body.innerHTML = `<p class="nt-dlg-note">Не удалось подготовить приглашение: ${esc((e && e.message) || e)}</p>`;
    }
  }
  foot.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'copy' && code) navigator.clipboard.writeText(code).then(() => toast('Код приглашения скопирован')).catch(() => { const t = body.querySelector('textarea'); if (t) { t.select(); toast('Нажмите Ctrl+C, чтобы скопировать'); } });
    if (b.dataset.a === 'reset') { team.resetInvite(spaceId); fill(); toast('Создан новый код — старые приглашения больше не работают'); }
  });
  await fill();
  return dlg;
}

// ───────── чат пространства ─────────
/** Панель чата. → { el, render(), focus() } */
export function createChat(team, { onSend }) {
  const el = html(
    '<aside class="nt-chat" aria-label="Чат пространства">' +
    `<header class="nt-chat-head"><span class="nt-chat-title">${icon('chat')}Чат</span><span class="nt-chat-people"></span>` +
    `<button type="button" class="icon-btn" data-a="close-chat" data-tip="Скрыть чат" aria-label="Скрыть чат">${icon('x')}</button></header>` +
    '<div class="nt-chat-list" role="log" aria-live="polite"></div>' +
    '<form class="nt-chat-form"><textarea class="nt-chat-input" rows="1" maxlength="4000" placeholder="Сообщение команде"></textarea>' +
    `<button type="submit" class="icon-btn nt-chat-send" aria-label="Отправить" data-tip="Отправить" data-kbd="Enter">${icon('send')}</button></form></aside>`);
  const list = el.querySelector('.nt-chat-list');
  const input = el.querySelector('.nt-chat-input');
  const people = el.querySelector('.nt-chat-people');
  let space = null;

  function render(spaceId) {
    space = spaceId;
    const msgs = team.chat(spaceId);
    const me = team.me.id;
    list.textContent = '';
    if (!msgs.length) {
      list.innerHTML = '<div class="nt-chat-empty">Сообщений пока нет. Здесь удобно договориться, кто что пишет.</div>';
    }
    let prev = null;
    for (const m of msgs.slice(-300)) {
      const mine = m.user.id === me;
      const row = document.createElement('div');
      row.className = 'nt-msg' + (mine ? ' mine' : '');
      const same = prev && prev.user.id === m.user.id && m.at - prev.at < 5 * 60e3;
      if (!same) {
        const head = document.createElement('div');
        head.className = 'nt-msg-head';
        const who = document.createElement('b');
        who.textContent = mine ? 'Вы' : m.user.name;
        const when = document.createElement('span');
        when.textContent = Date.now() - m.at < 864e5 ? tf.format(m.at) : df.format(m.at);
        head.append(who, when);
        row.appendChild(head);
      }
      const text = document.createElement('div');
      text.className = 'nt-msg-text';
      text.textContent = m.text;
      row.appendChild(text);
      list.appendChild(row);
      prev = m;
    }
    list.scrollTop = list.scrollHeight;
    const users = team.users(spaceId);
    people.innerHTML = users.map((u) => avatar(u, 'sm')).join('');
    const can = team.canEdit(spaceId);
    input.disabled = !can;
    input.placeholder = can ? 'Сообщение команде' : 'Нет связи с пространством';
  }

  function send() {
    const t = input.value.trim();
    if (!t || !space) return;
    if (onSend(space, t)) { input.value = ''; autosize(); }
  }
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  return { el, render, focus: () => input.focus() };
}
