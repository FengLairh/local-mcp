<div align="center">

<h1>LocalMCP</h1>

<p><strong>ローカル PC / Mac をクラウド版 Gemini・ChatGPT にワンクリック接続するオープンソースデスクトップアプリ</strong></p>

<p>ログイン不要トンネル · Everything / Spotlight ミリ秒検索 · Cua 背景デスクトップ操作 · スマホ対応リモコン · 内蔵スキルパック</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="Apache-2.0 License" /></a>
</p>

<p>
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <strong>日本語</strong>
</p>

<p>
  <a href="#ダウンロード">ダウンロード</a> · <a href="#使い方">使い方</a> · <a href="#内蔵ツールとスキル">内蔵ツール</a> · <a href="https://github.com/ssesweb/local-mcp/releases/latest">リリース一覧</a> · <a href="https://github.com/ssesweb/local-mcp/issues">不具合報告</a>
</p>

</div>

<br>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-ja.webp" width="820" alt="LocalMCP ワンクリック接続と URL コピーのデモ" />
</p>
<p align="center"><sub>Step 01 · ワンクリックでスマートトンネル接続＆URL コピー（シークレットキーは標準でマスク保護）</sub></p>

<details>
<summary>macOS Apple Silicon ネイティブ画面＆メニューバー常駐のスクリーンショットを見る</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/desktop-mac-standby.jpg" width="820" alt="macOS デスクトップ＆メニューバー" />
</p>
<p align="center"><sub>macOS · Apple Silicon ネイティブ対応＆メニューバー常駐</sub></p>
</details>

<br>

## ダウンロード

### デスクトップ版（ランタイム・トンネル・検索エンジン同梱）

| OS | 種類 | 直接ダウンロード（常に最新版） |
| :--- | :--- | :--- |
| Windows x64 | インストーラー版（MSI サイレント更新対応） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| Windows x64 | ポータブル版（ZIP） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | ディスクイメージ（DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |

> macOS 初回起動時に未署名の警告が表示された場合は、「システム設定 → プライバシーとセキュリティ」から「このまま開く」を選択するか、下のワンライン導入コマンドをご利用ください（隔離属性を自動解除します）。
>
> 過去バージョンおよび `SHA256SUMS.txt` は [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest) をご確認ください。

#### ワンライン高速インストール（レジューム対応・SHA-256 検証・自動サイレント導入）

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.ps1 | iex
```

```bash
# macOS (Apple Silicon)
curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.sh | bash
```

#### AI Agent に自動導入・設定を任せる（Claude Code / Codex / Cursor / Antigravity へ貼り付け）

```text
https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md を読み込み、手順に従ってこの端末へ LocalMCP を自動インストール・起動・設定してください（下に VPS または FRP 情報を追記した場合は、カスタム FRP 公開トンネルもあわせて設定してください）：
```

### CLI 版

デスクトップ版インストーラー（MSI / DMG）には Electron 45.6 / Node 24.23 が同梱されており、別途 Node.js を導入する必要はありません。CLI / `npx localmcp-cli` のみシステム **Node.js >= 24** が必要です（`npx localmcp-cli` で起動、スマホ・タブレット対応コンソールの URL 表示は `npx localmcp-cli ui`）。

<br>

## 使い方

### 1. ワンクリック接続して URL をコピー

**LocalMCP** を開き、中央リングをクリックして接続します（上部デモ参照、**自動 / 简体中文 / English / 日本語** 切替対応）。**接続 URL をコピー** してクラウド AI に貼り付けるか、**スマホリモコン** で QR コードを読み取ります。

### 2. クラウド AI に LocalMCP を登録

<details open>
<summary><strong>Gemini Web 連携デモ</strong>（カスタマイズ → URL 貼付 → ツール確認・接続）</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-ja.webp" width="820" alt="Gemini Web での LocalMCP 連携デモ" />
</p>
</details>

<details>
<summary><strong>ChatGPT Web 連携デモ</strong>（プラグイン → カスタム MCP 追加 → 認証なし）</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-ja.webp" width="820" alt="ChatGPT Web での LocalMCP 連携デモ" />
</p>
</details>

### 3. チャットで `@LocalMCP` を呼び出してリアルタイム操作

クラウドチャットで `@` を入力して登録済みの LocalMCP を選択すれば、ローカル PC の稼働確認・ファイル検索・安全なコマンド実行をリアルタイムで行えます。ウィンドウを閉じるとトレイに軽量常駐し、許可フォルダ・権限・内蔵スキルパックをいつでも切り替えられます。

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-ja.webp" width="820" alt="Gemini チャットで @LocalMCP を実行するデモ" />
</p>

<details>
<summary><strong>活用のポイント（URL の秘密保持 · ウィンドウを閉じて省メモリ常駐 · 固定 URL · AGENTS.md と常用スキル固定）</strong></summary>
<br>

- **接続 URL は自分専用に保管**：標準の一時暗号化 URL は切断すると失効し許可フォルダのみを公開しますが、`secret-key` を含む URL は端末の鍵と同等です。第三者へ共有せず、万一漏洩した際は「ランダム」でキーを更新すれば旧 URL を即座に無効化できます。
- **ウィンドウを閉じて省メモリ常駐**：接続中に右上の `×` を閉じても切断されず、UI メモリを自動解放してシステムトレイで軽量動作を続けます。
- **専用 URL を固定して再登録不要に**：Cloudflare ドメイン連携、または「設定 → カスタム FRP」の Agent 自動設定指示を使えば、再起動後も同じ URL で接続できます。
- **標準ルールと常用スキルを優先同期**：`05 ガイド` で `AGENTS.md` を関連付け、`06 スキル` で最大 10 個の常用スキルをピン留めすると、接続時にクラウド AI へ優先共有されます。

</details>

<br>

## 内蔵ツールとスキル

OS に応じて必要なツールのみをスリムに公開し、`GUIDE.md` 優先ルールと多言語対応ローカルスキル（`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`）を自動連携します：

- **ファイル操作＆ミリ秒検索**：`list_directory`、`read_file`、`write_file`、`edit_file`、`apply_patch`、`transfer_file`、`search_files`（Windows はネイティブ IPC で既存 Everything を優先再利用／内蔵フォールバック、macOS は Spotlight `mdfind` で高速検索）
- **シェル・ポートプレビュー＆自己更新**：`computer_status`、`code_diagnostics`、`run_shell`、`run_powershell`、`run_command`、`expose_port`（SSH 不要のローカルポート＆クラウドサンドボックス逆中継プレビュー）、`self_update`（ランタイム自己診断・自動更新制御・トンネル無瞬断インプレース再読込・SHA-256 検証付きフルパッケージサイレント更新）
- **背景デスクトップ操作**：`desktop_inspect`、`desktop_act`、`take_screenshot`、`open_target`、`run_applescript` ほか（マウスを奪わない Cua 背景アクセシビリティ操作）
- **マルチエージェント連携＆スキルパック**：`agent_list`、`agent_register`、`agent_dispatch`、`agent_result`、`agent_notify`、および表示言語に自動追従する `localmcp-mesh`・`localmcp-calendar`（Windows / macOS カレンダー連携）

<br>

## コミュニティ

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain) — 最新アップデート・フィードバック
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues) — 不具合報告・機能要望
- **LINUX DO**: [linux.do](https://linux.do) — 開発者・AI ビルダー向けのコミュニティ

<details>
<summary>WeChat グループ（LocalMCP）＆ QQ グループ（<code>801123215</code>）QR コード</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="LocalMCP WeChat Group QR" /><br />
      <sub>WeChat グループ (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="LocalMCP QQ Group QR (801123215)" /><br />
      <sub>QQ グループ (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="Author WeChat QR (Quiet_Phoenix)" /><br />
      <sub>開発者 WeChat (Quiet_Phoenix)</sub>
    </td>
  </tr>
</table>
</details>

<br>

## ライセンスと連絡先

`secret-key` を含む接続 URL は端末の操作権限に直結するため、ご自身の信頼できるクライアントのみで使用してください。

本プロジェクトは [Apache License 2.0](../LICENSE) の下で公開されています（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。ライセンス第 4(d) 項に従い、再配布および派生物には [NOTICE](../NOTICE) 帰属ファイルを保持してください。同梱バイナリおよび依存ライブラリの表記は [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) を参照してください。

**Tong Li（QuietPhoenix）** による個人設計・メンテナンスです。**AI / Agent エンジニアリング関連の採用・チーム参画**や技術相談は、X [@sses_alain](https://x.com/sses_alain)、`tongfeng5861#foxmail.com`（`#` を `@` に置換）、または [www.quietphoenix.top](https://www.quietphoenix.top) までお気軽にご連絡ください。
