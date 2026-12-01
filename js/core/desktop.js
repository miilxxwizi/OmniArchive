/* OmniArchive — мост к нативной части (Tauri).
 * OmniArchive — только настольная программа: если страницу открыли в обычном браузере, моста нет
 * (desktop === null), и app.js вместо каркаса показывает, где взять программу.
 */
const T = window.__TAURI__;

export const desktop = T && T.core ? {
  /** Вызов команды из src-tauri (см. invoke_handler в lib.rs). args — объект или байты (Uint8Array),
   *  options.headers — заголовки запроса (например, для команд, принимающих байты). */
  invoke: (cmd, args, options) => T.core.invoke(cmd, args, options),
  /** Подписка на событие нативной части; возвращает Promise с функцией отписки. */
  listen: (event, cb) => (T.event ? T.event.listen(event, cb) : Promise.resolve(() => {})),
  /** Системный диалог выбора файла (плагин dialog); возвращает путь или null. */
  openFile: (options) => (T.dialog ? T.dialog.open(options) : Promise.reject(new Error('диалог выбора файла недоступен'))),
  /** Адрес для <img>/<video>/<iframe> по своему протоколу приложения (например, omnifile из explorer.rs). */
  protocolUrl: (protocol, path) => T.core.convertFileSrc(path, protocol),
  /** Канал для ответа команды по частям (tauri::ipc::Channel): onMessage получает каждое сообщение. */
  channel(onMessage) {
    const ch = new T.core.Channel();
    ch.onmessage = onMessage;
    return ch;
  },
} : null;
