<div align="center">

<h1>LocalMCP</h1>

<p><strong>One-Click Open-Source Desktop Bridge Connecting Your PC/Mac to Cloud Gemini & ChatGPT</strong></p>

<p>Zero-Login Tunneling · Cua Accessibility Desktop Control · Mobile QR Cockpit · Granular Permission Locks</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="MIT License" /></a>
</p>

<p>
  <a href="../README.md">简体中文</a> | English | <a href="README_JA.md">日本語</a> | <a href="https://github.com/ssesweb/local-mcp/releases/latest">Releases</a> | <a href="https://github.com/ssesweb/local-mcp/issues">Issues</a>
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

### Desktop App (Bundled Runtime & Tunnel Binaries)

| Platform | Type | Direct Download |
| :--- | :--- | :--- |
| Windows x64 | One-Click Silent Installer | [LocalMCP-0.1.3-win-x64-setup.exe](https://github.com/ssesweb/local-mcp/releases/download/v0.1.3/LocalMCP-0.1.3-win-x64-setup.exe) |
| Windows x64 | Portable ZIP | [LocalMCP-0.1.3-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/download/v0.1.3/LocalMCP-0.1.3-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | Disk Image (DMG) | [LocalMCP-0.1.3-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/download/v0.1.3/LocalMCP-0.1.3-mac-arm64.dmg) |

### CLI

On Node.js 20+, run `npx localmcp-cli` directly (`npx localmcp-cli ui` prints the mobile QR remote cockpit URL).

<br>

## Quick Start

1. Open **LocalMCP** and click the center ring to connect
2. Click **Copy URL** for Gemini / ChatGPT, or **Mobile Remote** to scan the QR code
3. Close the window to keep it running in the tray with live folder and permission switches

<br>

## Built-in Tools

On connect, LocalMCP injects host OS, allowed roots, `GUIDE.md` rules, and local skill indexes (`~/.agents`, `~/.codex`, `~/.claude`), exposing 28 permission-gated tools:

| Group | Tools | Purpose |
| :--- | :--- | :--- |
| Files | `list_directory` `read_file` `write_file` `edit_file` `apply_patch` `transfer_file` `search_files` | Paginated I/O, partial edits, multi-file diffs, chunked transfer, regex search |
| Shell | `computer_status` `code_diagnostics` `run_shell` `run_powershell` `run_command` `self_update` | UTF-8 shell, `tsc` / `ESLint` / `ruff` checks, zero-drop live update |
| Desktop | `desktop_inspect` `desktop_act` `take_screenshot` `open_target` `run_applescript` + pointer fallback | Background Cua accessibility tree & click/type without stealing cursor |
| Agents | `agent_list` `agent_register` `agent_dispatch` `agent_result` `agent_notify` | Orchestrate local Antigravity, Codex, Claude Code, and DSH sessions |

<br>

## License

Released under the [MIT License](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Third-party component attributions are listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
