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
| Windows x64 | One-Click Silent Installer | [LocalMCP-0.1.2-win-x64-setup.exe](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-setup.exe) |
| Windows x64 | Portable ZIP | [LocalMCP-0.1.2-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | Disk Image (DMG) | [LocalMCP-0.1.2-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-mac-arm64.dmg) |

### CLI

On Node.js 20+, run `npx localmcp-cli` directly (`npx localmcp-cli ui` prints the mobile QR remote cockpit URL).

<br>

## Quick Start

1. Launch **LocalMCP** and click the center ring to establish an encrypted HTTPS tunnel in 1 second (no Tailscale login required).
2. Click **Copy URL** to paste into Gemini Web/Mobile, ChatGPT, or Claude (`No authentication` — secret key embedded), or click **Mobile Remote** to scan the `/ui` QR code from your phone.
3. Closing the main window keeps the MCP server and tunnel running lightweight in the system tray / menu bar.

<br>

## Injected Agent Context & 28 Built-in Tools

### Default Injected Context (`MCP Instructions`)

Upon connection, LocalMCP automatically injects:
- Host OS, server version, and active **allowed root directories**.
- Default editing & shell rules (`edit_file` / `apply_patch` first, paginated `read_file`, chunked `transfer_file`, zero-drop `self_update`, native UTF-8 shell practices).
- Custom user rules from `GUIDE.md` and auto-discovered local skill libraries (`~/.agents/skills`, `~/.codex/skills`, `~/.claude/skills`, `~/.cursor/skills`, etc.).

### 28 Guarded Tools

- **Files & Patching (7)**: `list_directory` (list folder tree), `read_file` (paginated line/byte reads), `write_file` (create/overwrite/append), `edit_file` (exact partial replacement), `apply_patch` (atomic multi-file diff), `transfer_file` (chunked binary I/O & URL transfer), `search_files` (glob & regex search)
- **Shell & Diagnostics (6)**: `computer_status` (host status, rules & skills), `code_diagnostics` (`tsc` / `ESLint` / `ruff`), `run_shell` (cross-platform UTF-8 shell), `run_powershell` (Windows `pwsh 7`), `run_command` (shell-free exec), `self_update` (~370 KB zero-drop live update)
- **Cua Background Accessibility & Desktop (10)**: `desktop_inspect` (background app/window list & native UIA/AX tree), `desktop_act` (bundled Cua background click/type/hotkey without stealing cursor), `take_screenshot`, `open_target`, `run_applescript`, `get_cursor_position`, `move_mouse`, `mouse_click`, `press_keys`, `type_text`
- **Cross-Agent Orchestration (5)**: `agent_list` (discover Antigravity / Codex / Claude Code / DSH sessions), `agent_register`, `agent_dispatch` (async task dispatch), `agent_result` (non-blocking status & output), `agent_notify` (cross-session push & inbox)

<br>

## License

Released under the [MIT License](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Third-party component attributions are listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
