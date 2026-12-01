use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    web_part();
    stt_assets();
    tauri_build::build()
}

/// Веб-часть, которую встраивает Tauri (`frontendDist` = `../.web`). Обычно её кладёт
/// `scripts/tauri.js` (npm start / npm run dist); при сборке одним cargo в чистой копии репозитория
/// (`cargo test`, clippy, CI) папки ещё нет — тогда копируем сами, иначе `generate_context!` не соберётся.
fn web_part() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".into())).join("..");
    let web = root.join(".web");
    if web.join("index.html").is_file() {
        return;
    }
    for item in ["index.html", "css", "js", "data.json"] {
        copy_all(&root.join(item), &web.join(item));
    }
}

fn copy_all(from: &Path, to: &Path) {
    if from.is_dir() {
        let _ = fs::create_dir_all(to);
        for entry in fs::read_dir(from).into_iter().flatten().flatten() {
            copy_all(&entry.path(), &to.join(entry.file_name()));
        }
    } else if from.is_file() {
        if let Some(dir) = to.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::copy(from, to);
    }
}

/// Встроенное распознавание речи: файлы whisper.cpp и модели Whisper из папки, которую готовит
/// `scripts/stt.js` (путь — в OMNI_STT_DIR). Их список попадает в `$OUT_DIR/stt_assets.rs`, а main.rs
/// встраивает их в исполняемый файл. Если файлов нет, приложение собирается без распознавания речи.
fn stt_assets() {
    println!("cargo:rerun-if-env-changed=OMNI_STT_DIR");
    println!("cargo:rerun-if-env-changed=OMNI_STT_STAMP");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR")).join("stt_assets.rs");

    let mut stamp = String::new();
    let mut entries = Vec::new();
    if let Some(dir) = env::var_os("OMNI_STT_DIR").map(PathBuf::from).or_else(default_dir) {
        let list = dir.join("files.txt");
        if let (Ok(files), Ok(s)) = (fs::read_to_string(&list), fs::read_to_string(dir.join("stamp.txt"))) {
            println!("cargo:rerun-if-changed={}", list.display());
            for name in files.lines().map(str::trim).filter(|l| !l.is_empty()) {
                let path = dir.join(name);
                let safe = !name.contains(['/', '\\']) && !name.starts_with('.');
                if !safe || !path.is_file() {
                    println!("cargo:warning=распознавание речи: нет файла {name} — сборка без него");
                    entries.clear();
                    break;
                }
                entries.push((name.to_string(), path));
            }
            if !entries.is_empty() {
                stamp = s.trim().to_string();
            }
        }
    }

    let mut code = String::from("// Сгенерировано build.rs: файлы встроенного распознавания речи.\n");
    code += &format!("pub const STT_STAMP: &str = {stamp:?};\n");
    code += "pub static STT_FILES: &[(&str, &[u8])] = &[\n";
    for (name, path) in &entries {
        code += &format!("    ({:?}, include_bytes!({:?})),\n", name, path.to_string_lossy());
    }
    code += "];\n";
    fs::write(&out, code).expect("не удалось записать stt_assets.rs");
}

/// Папка по умолчанию — та же, что в scripts/build-paths.js.
fn default_dir() -> Option<PathBuf> {
    match env::var("CARGO_CFG_TARGET_OS").ok()?.as_str() {
        "windows" => Some(PathBuf::from(env::var_os("LOCALAPPDATA")?).join("OmniArchive-build").join("stt").join("windows-x64")),
        "linux" => {
            let cache = env::var_os("XDG_CACHE_HOME").map(PathBuf::from).or_else(|| Some(PathBuf::from(env::var_os("HOME")?).join(".cache")))?;
            Some(cache.join("omniarchive-build").join("stt").join("linux-x64"))
        }
        _ => None,
    }
}
