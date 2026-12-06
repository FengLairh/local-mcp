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

## Overview

**LocalMCP** is a stateless MCP (`Model Context Protocol`) server and cross-platform desktop client for **Windows, macOS, and Linux**. It lets cloud AI apps (**Gemini Web/Mobile, ChatGPT, Claude**) and local coding agents (**Codex, Claude Code, Antigravity, DSH, OpenCode**) safely operate your machine without Tailscale login or manual CLI setup.

## Key Capabilities

- **Zero-Login 1-Click HTTPS Tunnel**: Click the center ring to issue an authenticated HTTPS MCP endpoint in 1 second (supports Cloudflare Custom Domain, FRP, Pinggy, Tunnl.gg, localhost.run, and zero-auth localhost mode). Use your existing **Google AI Pro / ChatGPT Plus** web quota on local repositories without burning local IDE quota.
- **Bundled Cua Background Accessibility Engine (No Cursor Hijacking)**: Ships with MIT-licensed `Cua Driver v0.73.1` (`CUA_TELEMETRY_ENABLED=0`) out of the box on Windows and macOS. Exposes `desktop_inspect` and `desktop_act` to read native accessibility trees and click/type in the background while you keep using your mouse in the foreground.
- **Built-in Mobile QR Cockpit (`/ui`)**: Scan a QR code from the desktop app or `npx localmcp-cli ui` to monitor live sessions across **Antigravity, Codex, Claude Code, DSH, and OpenCode**, send follow-ups, queue prompts, or stop runaway tasks from your phone.
- **28 Guarded Tools & Real-Time Switches**: Folder allowlists, file writes, UTF-8 shell/PowerShell execution, multi-file patching, chunked transfers, `code_diagnostics`, Cua automation, and ~370 KB zero-drop `self_update`, all hot-toggleable with full local audit logs.

## Quick Start

### Desktop App (Windows & macOS)

Download the latest installer from [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest):

- **Windows x64 Installer**: `LocalMCP-<version>-win-x64-setup.exe`
- **Windows x64 Portable**: `LocalMCP-<version>-win-x64-portable.zip`
- **macOS Apple Silicon (M1–M4)**: `LocalMCP-<version>-mac-arm64.dmg`

1. Launch **LocalMCP** and click the center ring to connect.
2. Click **Copy URL** and paste it into Gemini, ChatGPT, or any Streamable HTTP MCP client (`No authentication` — the secret key is embedded in the URL), or click **Mobile Remote** to scan the `/ui` QR code.

### CLI (`npx localmcp-cli`)

Requires Node.js 20+:

```bash
npx localmcp-cli
npx localmcp-cli --read-only --root . --tunnel local --daemon
npx localmcp-cli ui
```

## License

Released under the [MIT License](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)).
