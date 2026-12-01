//! OmniArchive — оболочка настольного приложения (Tauri).
//! Интерфейс целиком в веб-части (index.html, css, js, data.json); здесь — окно,
//! полноэкранный режим, запрет второго экземпляра, локальные модели (models.rs) и движок их
//! запуска (llm.rs), хранилище встроенного проводника (explorer.rs), заметки (notes.rs),
//! соединения командной работы в заметках (team.rs), чаты с ИИ (chats.rs), архив (archive.rs),
//! планы с задачами (planner.rs), тайм-трекер статистики (stats.rs), встроенное распознавание
//! речи для голосового ввода (stt.rs: движок — stt_engine.rs, диктовка по ходу речи —
//! stt_stream.rs) и громкость компьютера на время записи (audio.rs).

mod archive;
mod audio;
mod chats;
mod explorer;
mod llm;
mod models;
mod notes;
mod planner;
mod stats;
mod stt;
mod stt_engine;
mod stt_stream;
mod team;

pub use stt::Bundle as SttBundle;

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, RunEvent, WebviewWindow};

/// F11 — переключение полноэкранного режима.
#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<(), String> {
    let full = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!full).map_err(|e| e.to_string())
}

/// stt — встроенные файлы распознавания речи (их передаёт main.rs).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run(stt: SttBundle) {
    stt::set_bundle(stt);
    let app = tauri::Builder::default()
        // Микрофон — для голосового ввода ИИ-панели, чтение буфера обмена — для вставки ссылок и
        // картинок. Без этого Linux (WebKitGTK) молча отказывает, а Windows каждый раз спрашивает.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone | PermissionKind::ClipboardRead => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        // Второй экземпляр не запускаем — вместо этого показываем уже открытое окно.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        // Системный диалог выбора файла — для добавления своей модели.
        .plugin(tauri_plugin_dialog::init())
        .manage(models::Models::default())
        .manage(llm::Llm::default())
        .manage(stt::Stt::default())
        .manage(explorer::Explorer::default())
        .manage(team::Team::default())
        .manage(audio::Duck::default())
        // Файлы проводника для <img>, <video> и <iframe>: http://omnifile.localhost/<id>
        .register_asynchronous_uri_scheme_protocol(explorer::PROTOCOL, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(explorer::serve(&app, &request)));
        })
        // Картинки заметок для <img>: http://omninote.localhost/<id>
        .register_asynchronous_uri_scheme_protocol(notes::PROTOCOL, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(notes::serve(&app, &request)));
        })
        // Приложения из чатов для <iframe>: http://omniapp.localhost/<id>
        .register_asynchronous_uri_scheme_protocol(chats::PROTOCOL, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(chats::serve(&app, &request)));
        })
        // Медиа архива для <img>, <video> и <iframe>: http://omniarc.localhost/<имя>
        .register_asynchronous_uri_scheme_protocol(archive::PROTOCOL, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(archive::serve(&app, &request)));
        })
        .setup(|app| {
            models::cleanup_partial(app.handle());
            llm::cleanup(app.handle());
            stt::warm_up(app.handle());
            explorer::cleanup(app.handle());
            notes::cleanup(app.handle());
            chats::cleanup(app.handle());
            archive::cleanup(app.handle());
            planner::cleanup(app.handle());
            audio::recover(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            toggle_fullscreen,
            models::models_list,
            models::models_import,
            models::models_remove,
            models::models_adopt,
            models::models_download,
            models::models_cancel,
            llm::llm_status,
            llm::llm_engine_install,
            llm::llm_engine_cancel,
            llm::llm_engine_remove,
            llm::llm_unload,
            llm::llm_chat,
            llm::llm_cancel,
            llm::llm_warm,
            stt::stt_transcribe,
            stt::stt_prepare,
            stt::stt_stream_start,
            stt::stt_stream_push,
            stt::stt_stream_finish,
            stt::stt_stream_cancel,
            audio::audio_duck,
            explorer::explorer_list,
            explorer::explorer_upload_begin,
            explorer::explorer_upload_chunk,
            explorer::explorer_upload_finish,
            explorer::explorer_upload_abort,
            explorer::explorer_rename,
            explorer::explorer_remove,
            explorer::explorer_restore,
            explorer::explorer_favorite,
            explorer::explorer_touch,
            explorer::explorer_open,
            explorer::explorer_reveal,
            explorer::explorer_read,
            explorer::explorer_image,
            notes::notes_load,
            notes::notes_put,
            notes::notes_remove,
            notes::notes_restore,
            notes::notes_doc_put,
            notes::notes_media_put,
            notes::notes_media_read,
            notes::notes_media_missing,
            notes::notes_open_url,
            team::team_listen,
            team::team_unlisten,
            team::team_connect,
            team::team_send,
            team::team_close,
            team::team_addresses,
            chats::chats_load,
            chats::chats_put,
            chats::chats_remove,
            chats::chats_restore,
            chats::chats_doc_put,
            chats::chats_app_put,
            archive::archive_load,
            archive::archive_put,
            archive::archive_remove,
            archive::archive_restore,
            archive::archive_doc_put,
            archive::archive_page_put,
            archive::archive_page_get,
            archive::archive_media_put,
            archive::archive_open_url,
            archive::archive_reveal,
            archive::archive_fetch,
            archive::archive_fetch_media,
            planner::planner_load,
            planner::planner_put,
            planner::planner_remove,
            planner::planner_restore,
            planner::planner_doc_put,
            stats::stats_load,
            stats::stats_month_put,
            stats::stats_doc_put,
        ])
        .build(tauri::generate_context!())
        .expect("не удалось запустить OmniArchive");

    app.run(|app, event| {
        // при выходе останавливаем движок модели — иначе он остался бы в памяти — и возвращаем
        // громкость, если окно закрыли посреди записи голоса
        if let RunEvent::Exit = event {
            llm::shutdown(app);
            audio::shutdown(app);
            stt::shutdown(app);
        }
    });
}
