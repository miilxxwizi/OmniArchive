// В релизной сборке не открываем консольное окно.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Файлы встроенного распознавания речи (whisper.cpp и модель Whisper) — см. build.rs и scripts/stt.js.
// Они встраиваются только в исполняемый файл: тесты и проверка библиотеки их не касаются.
include!(concat!(env!("OUT_DIR"), "/stt_assets.rs"));

fn main() {
    omniarchive_lib::run(omniarchive_lib::SttBundle { stamp: STT_STAMP, files: STT_FILES })
}
