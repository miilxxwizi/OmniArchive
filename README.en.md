<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="112" alt="">

# OmniArchive

**A workspace with local AI**: files, notes, chats with a model, a web archive, tasks and a time tracker in one window.
Language models and speech recognition run on your own computer — no cloud, no subscriptions, no data leaving your machine.

[![CI](https://github.com/miilxxwizi/OmniArchive/actions/workflows/ci.yml/badge.svg)](https://github.com/miilxxwizi/OmniArchive/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/miilxxwizi/OmniArchive?color=2f81f7)](https://github.com/miilxxwizi/OmniArchive/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Windows and Linux](https://img.shields.io/badge/Windows%20%C2%B7%20Linux-x64-555)

[**Download**](https://github.com/miilxxwizi/OmniArchive/releases/latest) · [Features](#features) · [Install](#install) · [Development](#development) · [Русский](README.md)

<img src="docs/screenshots/home.png" alt="OmniArchive home screen" width="880">

</div>

> The interface is in Russian. Voice input understands Russian (GigaAM-v3) and other languages (Whisper).

## Features

- **Six sections, one AI panel.** Explorer, Notes, AI Chats, Archive, Plans & Tasks and Statistics share a command panel at the bottom that accepts text, files, photos and voice.
- **Offline AI.** Language models run locally through [llama.cpp](https://github.com/ggml-org/llama.cpp) (CPU or Vulkan GPU); speech recognition is built into the app and works right after installation.
- **Talk instead of clicking.** “Remind me to call Ivan tomorrow”, “Start a timer, I'm studying English”, “Save this to the archive under Articles” — sections handle such requests on their own, even without a model; anything else goes to the model, which answers or turns the request into a command for the right section. It remembers the conversation, so “delete it” refers to the note you just opened.
- **Explorer** — built-in file storage with an in-app viewer for Office documents, PDF, EPUB, images (including PSD, RAW, HEIC), video, audio, archives and syntax-highlighted code.
- **Notes** — block editor with a `/` menu, tables, charts and images, a glossary with in-text highlights, and real-time collaboration over a LAN or VPN.
- **AI Chats** — conversations with local models, plugins (translator, editor, programmer, app generator) and a history of requests from every section; generated apps run in a sandbox.
- **Archive** — links, articles with offline reader-mode copies, code, prompts, quotes and references, with summaries and tags.
- **Plans & Tasks** — kanban and list views, projects, due dates parsed from speech, priorities and AI-generated subtasks.
- **Statistics** — a time tracker with a timer, pomodoro, day timeline, session log and dashboards.

## Install

**Windows 10/11 (x64)** — download `OmniArchive-Setup-<version>.exe` (per-user installer, no admin rights) or `OmniArchive-<version>-portable.exe` from the [latest release](https://github.com/miilxxwizi/OmniArchive/releases/latest), or run in PowerShell:

```powershell
irm https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.ps1 | iex
```

**Linux (x86_64, glibc 2.35+: Ubuntu 22.04+, Debian 12+, Fedora 36+, …)** — the script picks `.deb`, `.rpm` or AppImage and verifies the checksum:

```bash
curl -fsSL https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.sh | bash
```

Then open “Локальные модели” (Local models) at the bottom of the sidebar, install the llama.cpp engine (“Для процессора” — CPU, or “Для видеокарты” — Vulkan GPU) and download a model: Qwen3.5 4B is recommended, Qwen3.5 2B suits low-end machines. 8 GB of RAM is enough to start.

## Development

The UI is plain HTML, CSS and JavaScript (ES modules, no bundler, no npm libraries); the shell and heavy lifting are [Tauri 2](https://tauri.app) in Rust. You need Node.js 22+, Rust stable, and Visual Studio Build Tools (C++) on Windows or the [Tauri Linux prerequisites](https://tauri.app/start/prerequisites/#linux).

```bash
git clone https://github.com/miilxxwizi/OmniArchive.git && cd OmniArchive
npm ci
npm start                      # dev build (downloads speech recognition files once, ~520 MB)
npm test                       # web tests, no browser needed
cd src-tauri && cargo test --lib
npm run dist                   # installers in dist/
```

OmniArchive is a desktop app only — there is no web version. Dev mode uses the same data folders as the installed app; to keep your data untouched, put `{ "identifier": "com.omniarchive.dev" }` into `dev.json` and run `npm start -- --config dev.json`.

Architecture, conventions and rules are documented in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (in Russian); see [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow. Releases are built by GitHub Actions from a `v*` tag.

## License

[MIT](LICENSE) © 2026 miilxxwizi. Third-party components (Tauri, llama.cpp, transcribe.cpp, ggml, GigaAM-v3, Whisper, Silero VAD) are MIT-licensed or dual-licensed MIT/Apache-2.0.
