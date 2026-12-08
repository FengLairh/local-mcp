<div align="center">

<h1>LocalMCP</h1>

<p><strong>One-Click Open-Source Desktop Bridge Connecting Your PC / Mac to Cloud Gemini & ChatGPT</strong></p>

<p>Zero-Login Tunneling · Millisecond Everything / Spotlight Search · Cua Background Desktop Control · Responsive Mobile Cockpit · Built-in Skill Packs</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="Apache-2.0 License" /></a>
</p>

<p>
  <a href="../README.md">简体中文</a> · <strong>English</strong> · <a href="README_JA.md">日本語</a>
</p>

<p>
  <a href="#download">Download</a> · <a href="#quick-start">Quick Start</a> · <a href="#built-in-tools--skills">Tools & Skills</a> · <a href="https://github.com/ssesweb/local-mcp/releases/latest">Releases</a> · <a href="https://github.com/ssesweb/local-mcp/issues">Issues</a>
</p>

</div>

<br>

<p align="center">
  <img src="screenshots/desktop-win-connected.jpg" width="820" alt="Windows Connected View" />
</p>
<p align="center"><sub>Windows · Smart Tunnel Connected (Secret Key Masked by Default)</sub></p>

<br>

<p align="center">
  <img src="screenshots/desktop-mac-standby.jpg" width="820" alt="macOS Desktop & Menu Bar" />
</p>
<p align="center"><sub>macOS · Native Apple Silicon Desktop & Menu Bar App</sub></p>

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

### CLI

On Node.js 20+, run `npx localmcp-cli` directly (`npx localmcp-cli ui` prints the responsive mobile / tablet / PC remote cockpit URL).

<br>

## Quick Start

1. Open **LocalMCP** and click the center ring to connect (supports **Auto / 简体中文 / English / 日本語**)
2. Click **Copy URL** to paste into Gemini / ChatGPT, or click **Mobile Remote** to scan the QR code
3. Close the window to stay lightweight in the system tray with live folder, permission, and skill-pack toggles

<br>

## Built-in Tools & Skills

On connect, LocalMCP prunes tools to the active OS, pins `GUIDE.md` rules to the top of instructions, and syncs auto-localized skills (`~/.agents`, `~/.codex`, `~/.claude`, `~/.cursor`, `~/.dsh`):

- **Files & Millisecond Search**: `list_directory`, `read_file`, `write_file`, `edit_file`, `apply_patch`, `transfer_file`, `search_files` (native Windows Everything IPC reuse + bundled fallback, native Spotlight `mdfind` on macOS)
- **Shell, Port Preview & Zero-Drop Updates**: `computer_status`, `code_diagnostics`, `run_shell`, `run_powershell`, `run_command`, `expose_port` (SSH-free local port & reverse cloud-sandbox preview over active tunnel), `self_update` (~300ms live hot-swap without dropping active tunnels)
- **Background Desktop Control**: `desktop_inspect`, `desktop_act`, `take_screenshot`, `open_target`, `run_applescript` + pointer fallback (Cua accessibility tree inspection & actions without stealing mouse focus)
- **Multi-Agent Mesh & Skill Packs**: `agent_list`, `agent_register`, `agent_dispatch`, `agent_result`, `agent_notify`, plus auto-localized `localmcp-mesh` and cross-platform `localmcp-calendar` (Windows + macOS)

<br>

## License & Author

Keep URLs containing `secret-key` strictly private to your own trusted clients.

Released under the [Apache License 2.0](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Per Section 4(d) of the license, redistributions and derivative works must retain the [NOTICE](../NOTICE) attribution file. Third-party component notices are listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

Designed and maintained by **Tong Li (QuietPhoenix)**. Open to **AI / Agent engineering roles**, enterprise adoption, and technical collaboration — reach out at `tongfeng5861#foxmail.com` (replace `#` with `@`) or [www.quietphoenix.top](https://www.quietphoenix.top).
