<div align="center">

<h1>LocalMCP</h1>

<p><strong>ローカル PC / Mac をクラウド版 Gemini・ChatGPT にワンクリック接続するオープンソースデスクトップアプリ</strong></p>

<p>ログイン不要トンネル · Cua アクセシビリティ背景操作 · スマホ QR リモコン · 細粒度権限ロック</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="MIT License" /></a>
</p>

<p>
  <a href="../README.md">简体中文</a> | <a href="README_EN.md">English</a> | 日本語 | <a href="https://github.com/ssesweb/local-mcp/releases/latest">リリース</a> | <a href="https://github.com/ssesweb/local-mcp/issues">不具合報告</a>
</p>

</div>

<br>

<p align="center">
  <img src="screenshots/desktop-win-connected.jpg" width="820" alt="Windows 接続画面" />
</p>
<p align="center"><sub>Windows · スマートトンネル接続完了（シークレットキーは標準でマスク保護）</sub></p>

<br>

<p align="center">
  <img src="screenshots/desktop-mac-standby.jpg" width="820" alt="macOS デスクトップ＆メニューバー" />
</p>
<p align="center"><sub>macOS · Apple Silicon ネイティブ対応＆メニューバー常駐</sub></p>

<br>

## ダウンロード

### デスクトップ版（ランタイム・トンネル同梱）

| OS | 種類 | 直接ダウンロード |
| :--- | :--- | :--- |
| Windows x64 | インストーラー版（ワンクリック更新対応） | [LocalMCP-0.1.4-win-x64-setup.exe](https://github.com/ssesweb/local-mcp/releases/download/v0.1.4/LocalMCP-0.1.4-win-x64-setup.exe) |
| Windows x64 | ポータブル版（ZIP） | [LocalMCP-0.1.4-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/download/v0.1.4/LocalMCP-0.1.4-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | ディスクイメージ（DMG） | [LocalMCP-0.1.4-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/download/v0.1.4/LocalMCP-0.1.4-mac-arm64.dmg) |

### CLI 版

Node.js 20+ 環境では `npx localmcp-cli` だけで起動できます（スマホ操作パネルの QR 表示は `npx localmcp-cli ui`）。

<br>

## 使い方

1. **LocalMCP** を開き、中央リングをクリックして接続
2. **URL をコピー** して Gemini / ChatGPT に貼るか、**スマホリモコン** で QR を読取
3. ウィンドウを閉じるとトレイに常駐し、フォルダと権限を即時切替

<br>

## 内蔵ツール

接続時に OS・許可フォルダ・`GUIDE.md`・ローカル Skill 索引（`~/.agents` / `~/.codex` / `~/.claude`）を自動注入し、28 ツールを制御公開します：

| 分類 | ツール | 用途 |
| :--- | :--- | :--- |
| ファイル | `list_directory` `read_file` `write_file` `edit_file` `apply_patch` `transfer_file` `search_files` | 分割読込、部分置換、複数差分適用、チャンク転送、正規表現検索 |
| シェル | `computer_status` `code_diagnostics` `run_shell` `run_powershell` `run_command` `self_update` | UTF-8 シェル、`tsc` / `ESLint` / `ruff` 診断、無瞬断更新 |
| デスクトップ | `desktop_inspect` `desktop_act` `take_screenshot` `open_target` `run_applescript` ほか | マウスを奪わない Cua 背景ツリー読取・操作、スクショ、自動化 |
| エージェント | `agent_list` `agent_register` `agent_dispatch` `agent_result` `agent_notify` | Antigravity・Codex・Claude Code・DSH の進行確認と委譲 |

<br>

## ライセンス

[MIT License](../LICENSE)（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。同梱バイナリおよび依存ライブラリのライセンス表記は [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) を参照してください。
