<div align="center">

<h1>LocalMCP</h1>

<p><strong>One-Click Open-Source Desktop Bridge Connecting Your PC / Mac to Cloud Gemini & ChatGPT</strong></p>

<p>Zero-Login Tunneling · Millisecond Everything / Spotlight Search · Cua Background Desktop Control · Responsive Mobile Cockpit · Built-in Skill Packs</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/badges/version.svg" alt="version" /></a>
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/badges/license.svg" alt="Apache-2.0 License" /></a>
</p>

<p>
  <strong>English</strong> · <a href="docs/README_ZH.md">简体中文</a> · <a href="docs/README_JA.md">日本語</a>
</p>

<p>
  <a href="#download">Download</a> · <a href="#quick-start">Quick Start</a> · <a href="#built-in-tools--skills">Tools & Skills</a> · <a href="https://github.com/ssesweb/local-mcp/releases/latest">Releases</a> · <a href="https://github.com/ssesweb/local-mcp/issues">Issues</a>
</p>

</div>

<br>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-en.webp" width="820" alt="LocalMCP One-Click Connect and Copy URL Demo" />
</p>
<p align="center"><sub>Step 01 · One-Click Smart Tunnel Connect &amp; Copy URL (Secret Key Masked by Default)</sub></p>

<details>
<summary>View macOS Apple Silicon native desktop &amp; menu bar screenshot</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/desktop-mac-standby.jpg" width="820" alt="macOS Desktop & Menu Bar" />
</p>
<p align="center"><sub>macOS · Native Apple Silicon Desktop &amp; Menu Bar App</sub></p>
</details>

<br>

## Download

### Desktop App (Bundled Runtime, Tunnel & Search Binaries)

| Platform | Type | Direct Download (Always Latest) |
| :--- | :--- | :--- |
| Windows x64 | One-Click Silent MSI Installer | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| Windows x64 | Portable ZIP | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | Disk Image (DMG) | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |

> On macOS first launch, if prompted about an unsigned app, open **System Settings → Privacy & Security** and click **Open Anyway**, or use the one-line installer below (automatically clears quarantine attributes).
>
> Checksums (`SHA256SUMS.txt`) and all assets are available on [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest).

#### One-Line Quick Install (Resumable Download + SHA-256 Verification + Silent Install)

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.ps1 | iex
```

```bash
# macOS (Apple Silicon)
curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.sh | bash
```

#### Let Your AI Agent Install & Configure (Copy to Claude Code / Codex / Cursor / Antigravity)

```text
Read https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md and install, launch, and configure LocalMCP on this machine (if I provide VPS or FRP info below, also configure my custom FRP public tunnel):
```

### CLI

Desktop installers already bundle Electron 45.6 (Node 24.23), so no separate Node.js installation is needed. For standalone CLI / `npx localmcp-cli` usage on **Node.js >= 24**, run `npx localmcp-cli` directly (`npx localmcp-cli ui` prints the responsive mobile / tablet / PC remote cockpit URL).

<br>

## Quick Start

### 1. Start Tunnel & Copy Connector URL

Open **LocalMCP** and click the center ring to connect (shown in the hero demo above; supports **Auto / 简体中文 / English / 日本語**), then click **Copy Connector URL** or open **Mobile Remote** to scan the QR code.

### 2. Connect LocalMCP in Cloud AI

<details open>
<summary><strong>Gemini Web Setup</strong> (More → Customize → Paste MCP URL → Confirm Tools)</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-en.webp" width="820" alt="Connect LocalMCP in Gemini Web Demo" />
</p>
</details>

<details>
<summary><strong>ChatGPT Web Setup</strong> (Plugins → Add Custom MCP Server → No Authentication)</summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-en.webp" width="820" alt="Connect LocalMCP in ChatGPT Web Demo" />
</p>
</details>

### 3. Invoke `@LocalMCP` Live in Chat

Type `@` in your cloud chat to pick your linked LocalMCP instance and run guarded local queries, file search, or shell actions live; closing the window keeps LocalMCP lightweight in the system tray with real-time folder, permission, and skill-pack toggles.

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-en.webp" width="820" alt="Invoke @LocalMCP Live in Gemini Chat Demo" />
</p>

<details>
<summary><strong>Good to Know (URL Privacy · Lightweight Tray Mode · Permanent Domain · Preset AGENTS.md &amp; Top Skills)</strong></summary>
<br>

- **Keep your connector URL private**: Temporary encrypted URLs expire on disconnect and restrict access to your selected folders, but any URL containing `secret-key` acts as a key to your workspace—paste it only into your own AI client, and click **Random** anytime to revoke old links.
- **Close the window to save memory**: Clicking `×` while connected keeps the tunnel running lightweight in the system tray and frees the UI renderer memory automatically.
- **Pin a permanent URL**: Bind a Cloudflare domain or copy the one-click Agent Prompt under **Settings → Custom FRP** so your connector URL never changes across reboots.
- **Preset instructions &amp; top skills**: Link your global `AGENTS.md` in `05 Guide` and pin up to 10 go-to skills in `06 Skills` so cloud AI applies your preferences immediately on connect.

</details>

<br>

## Built-in Tools & Skills

On connect, LocalMCP prunes tools to the active OS, pins `GUIDE.md` rules to the top of instructions, and syncs auto-localized skills (`~/.agents`, `~/.codex`, `~/.claude`, `~/.cursor`, `~/.dsh`):

- **Files & Millisecond Search**: `list_directory`, `read_file`, `write_file`, `edit_file`, `apply_patch`, `transfer_file`, `search_files` (native Windows Everything IPC reuse + bundled fallback, native Spotlight `mdfind` on macOS)
- **Shell, Port Preview & Zero-Drop Control**: `computer_status`, `code_diagnostics`, `run_shell`, `run_powershell`, `run_command`, `expose_port` (SSH-free local port & reverse cloud-sandbox preview over active tunnel), `self_update` (runtime introspection, auto-update policy control, zero-drop in-place backend reload, and SHA-256 verified full-package silent upgrades)
- **Background Desktop Control**: `desktop_inspect`, `desktop_act`, `take_screenshot`, `open_target`, `run_applescript` + pointer fallback (Cua accessibility tree inspection & actions without stealing mouse focus)
- **Multi-Agent Mesh & Skill Packs**: `agent_list`, `agent_register`, `agent_dispatch`, `agent_result`, `agent_notify`, plus auto-localized `localmcp-mesh` and cross-platform `localmcp-calendar` (Windows + macOS)

<br>

## Community

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain) — Release updates, workflows, and direct feedback.
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues) — Bug reports and feature requests.
- **LINUX DO**: [linux.do](https://linux.do) — A new ideal tech community for developers and AI builders.

<details>
<summary>WeChat Community Group (微信交流群) &amp; QQ Group (<code>801123215</code>) QR Codes</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="LocalMCP WeChat Community Group QR" /><br />
      <sub>WeChat Group (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="LocalMCP QQ Group QR (801123215)" /><br />
      <sub>QQ Group (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="Author WeChat QR (Quiet_Phoenix)" /><br />
      <sub>Author WeChat (Quiet_Phoenix)</sub>
    </td>
  </tr>
</table>
</details>

<br>

## License & Author

Keep URLs containing `secret-key` strictly private to your own trusted clients.

Released under the [Apache License 2.0](LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Per Section 4(d) of the license, redistributions and derivative works must retain the [NOTICE](NOTICE) attribution file. Third-party component notices are listed in [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).

Designed and maintained by **Tong Li (QuietPhoenix)**. Open to **AI / Agent engineering roles**, enterprise adoption, and technical collaboration — reach out via X [@sses_alain](https://x.com/sses_alain), `tongfeng5861#foxmail.com` (replace `#` with `@`), or [www.quietphoenix.top](https://www.quietphoenix.top).
