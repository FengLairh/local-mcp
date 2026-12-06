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

## 概要

**LocalMCP** は、Tailscale のアカウント登録や煩雑な CLI 設定なしで、**Web版・アプリ版 Gemini / ChatGPT / Claude** から自宅の Windows・macOS・Linux を安全に操作できる MIT オープンソースの MCP サーバー＆デスクトップクライアントです。

## 主な特徴

- **ログイン不要・ワンクリック HTTPS 発行**：中央リングをクリックするだけで暗号化 HTTPS アドレスを即座に生成。Antigravity やローカル IDE の枠を消費せず、**Google AI Pro / ChatGPT Plus** の Web 枠でローカル開発・ファイル操作を完結できます。
- **Cua バックグラウンド操作エンジン標準同梱（マウスを奪わない）**：MIT 版 `Cua Driver v0.73.1`（テレメトリ完全無効）を Windows / macOS 版に同梱。前面でゲームや作業を続けたまま、AI が裏でネイティブ UI ツリーを読み取り静かにアプリを操作します。
- **スマホ QR リモートコックピット（`/ui`）**：QR コードを読み取るだけで、PC 内の **Antigravity・Codex・Claude Code・DSH・OpenCode** セッションの進行確認、追撃指示、ワンタップ停止がスマホから行えます。
- **細粒度なリアルタイム権限管理**：許可フォルダ、ファイル書込、シェル実行、バックグラウンド操作を個別のスイッチで即時制御し、すべての高権限操作をローカル監査ログに記録します。

## クイックスタート

- **デスクトップ版（Windows / macOS）**：[GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest) からインストーラーをダウンロードして起動し、中央のリングをクリックするだけです。
- **CLI 版（Node.js 20+）**：`npx localmcp-cli`（スマホ操作パネル表示は `npx localmcp-cli ui`）。

## ライセンス

[MIT License](../LICENSE)（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）のもとで公開されています。
