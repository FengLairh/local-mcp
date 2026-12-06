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
| Windows x64 | インストーラー版（ワンクリック更新対応） | [LocalMCP-0.1.2-win-x64-setup.exe](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-setup.exe) |
| Windows x64 | ポータブル版（ZIP） | [LocalMCP-0.1.2-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | ディスクイメージ（DMG） | [LocalMCP-0.1.2-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-mac-arm64.dmg) |

### CLI 版

Node.js 20+ 環境では `npx localmcp-cli` だけで起動できます（スマホ操作パネルの QR 表示は `npx localmcp-cli ui`）。

<br>

## 使い方

1. **LocalMCP** を起動し、中央リングをクリックして暗号化トンネルを接続（Tailscale 登録不要）。
2. **URL をコピー** して Web/アプリ版 Gemini・ChatGPT に貼り付けるか、**スマホリモコン** から QR を読み取って `/ui` 管理パネルを開きます。
3. ウィンドウを閉じてもトレイ／メニューバーに軽量常駐し、フォルダや権限スイッチを即時切り替えられます。

<br>

## 自動注入コンテキスト＆内蔵 28 ツール

### 接続時に AI へ自動注入される情報（`MCP Instructions`）

- 実行 OS、バージョン、許可されたルートフォルダ一覧。
- 安全操作ルール（`edit_file` / `apply_patch` 優先、分割読込 `read_file`、無瞬断更新 `self_update`、UTF-8 シェル規約）。
- `GUIDE.md` のカスタム指示とローカル Skill ディレクトリ（`Codex` / `Claude Code` / `Antigravity` / `Cursor` / `Agents` / `DSH`）の自動検出索引。

### 公開される 28 個の制御ツール

- **ファイル・パッチ（7）**：`list_directory`（一覧）、`read_file`（分割読込）、`write_file`（書込）、`edit_file`（部分置換）、`apply_patch`（複数ファイル差分適用）、`transfer_file`（チャンク転送・URL 送受信）、`search_files`（ファイル名・正規表現検索）
- **シェル・診断（6）**：`computer_status`（状態・権限確認）、`code_diagnostics`（`tsc` / `ESLint` / `ruff` 診断）、`run_shell`（UTF-8 シェル）、`run_powershell`（Windows `pwsh 7`）、`run_command`（直接実行）、`self_update`（無瞬断ホット更新）
- **Cua 背景操作・デスクトップ（10）**：`desktop_inspect`（裏でウィンドウ・アクセシビリティツリー取得）、`desktop_act`（マウスを奪わない Cua 背景クリック・入力）、`take_screenshot`、`open_target`、`run_applescript`、`get_cursor_position`、`move_mouse`、`mouse_click`、`press_keys`、`type_text`
- **マルチエージェント連携（5）**：`agent_list`（ローカルセッション検出）、`agent_register`、`agent_dispatch`（非同期タスク委譲）、`agent_result`（進捗・出力取得）、`agent_notify`（セッション間通知）

<br>

## ライセンス

[MIT License](../LICENSE)（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。同梱バイナリおよび依存ライブラリのライセンス表記は [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) を参照してください。
