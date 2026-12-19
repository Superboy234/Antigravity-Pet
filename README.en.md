<div align="center">

<img src="plugins/gemini-desktop-pet/assets/preview.png" alt="Gemini Pet desktop companion character preview" width="144" />

# Gemini Pet (`Antigravity-Pet`)

[繁體中文](README.md) | **English**

**Windows desktop pet, AI companion, and local `agy-local://` deep-link plugin suite for Google Antigravity.**

[![Release](https://img.shields.io/github/v/release/Superboy234/Antigravity-Pet)](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?logo=windows)](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)](plugins/antigravity-bridge/package.json)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](plugins/gemini-desktop-pet/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](plugins/gemini-desktop-pet/package.json)
[![Python](https://img.shields.io/badge/Python-Windows%20Broker-3776AB?logo=python&logoColor=white)](plugins/local-conversation-links/plugin.json)

</div>

> **繁體中文摘要**：**Gemini Pet（Antigravity-Pet）** 是專為 Windows 上 **Google Antigravity** 打造的開源桌面寵物與本機插件套件（基於 Electron、React、TypeScript、MCP 與 Python）。套件由 `antigravity-bridge`、`gemini-desktop-pet` 與 `local-conversation-links` 三個插件協同運作，提供即時對話通知、快速輸入與上下文附件、單選與指令權限快捷回覆、「碎碎念」陪伴互動與記憶同步、MCP 角色動作工具，以及本機 `agy-local://` 對話深鏈結導航。完整中文文件請參閱 [README.md](README.md)。

---

## Overview

**Gemini Pet** brings a lightweight, privacy-conscious desktop companion to **Google Antigravity** on Windows x64. Rather than scraping private reasoning or running intrusive background scanners, it pairs three coordinated Antigravity plugins—a managed local bridge, an Electron desktop pet with an MCP character-action server, and a local `agy-local://` URI protocol handler—so you can monitor public agent progress, reply quickly, interact with an animated character, and jump straight back into local conversations.

## Key Features

- **Animated Electron Desktop Pet (`gemini-desktop-pet`)**:
  - Ships with the multi-atlas smooth character pack **Gemini · 紫星 0.3** (`gemini-purple`, 11 animations: `idle`, `thinking`, `working`, `waiting`, `done`, `error`, `dragging`, `wave`, `celebrate`, `stretch`, `look`), fixed foot anchor, clickable hit regions (`head`, `body`), click squish/particles, mini toolbar mode, reduced-motion toggle, and custom character pack import.
  - Reflects live public Antigravity task states (`idle`, `thinking`, `working`, `waiting`, `done`, `error`) directly on your desktop and in the Windows system tray.
  - Features a pure-GPU DirectComposition liquid-glass underlay engine with 4 transparency presets (Classic 35% default), a minimal concentric single-pill toolbar with refined line icons, native Antigravity Settings integration, and background hot-update / hot-restart / rollback without restarting Antigravity.
- **Live Conversation Notifications & Quick Input**:
  - Desktop overlays and optional Windows system notifications for `waiting`, `error`, and `done` events.
  - Floating mini composer supporting background follow-up messaging (`chat.create` / `chat.send`), project routing, inline `@` mentions, `/` operations, browser context, and drag-and-drop / paste file attachments (up to 5 files, 20 MiB total per message).
  - Quick answers for single-choice questions (`question.answer`) and command permission prompts (`permission.answer`) when verified against the installed Antigravity desktop version.
- **Companion Small-Talk & Memory ("碎碎念")**:
  - Optional interactive companion mode with selectable personality tones (`warm`, `playful`, `quiet`), custom persona instructions, configurable proactive check-in intervals (30–240 min), daily limits (1–6/day), quiet hours, and local memory with optional sync to a dedicated Antigravity workspace rule.
- **MCP Character Action Server (`pet-actions`)**:
  - Exposes a local stdio MCP server (`gemini-desktop-pet_pet-actions`) with `list_actions` and `play_action({"actionId": "..."})`, allowing Antigravity agents to trigger declared animations only—without touching the desktop or approving permissions.
- **Local Deep Links (`agy-local://`)**:
  - Registers the per-user Windows URL protocol `agy-local://conversation/<lowercase-UUID>` and `agy-local://new` under `HKCU\Software\Classes\agy-local`.
  - Delegates safe window focus and exact conversation navigation to `antigravity-bridge`, strictly rejecting prompts, query strings, fragments, or shell parameters.
- **Privacy & Security by Design**:
  - Observes only public progress, tool names, and lifecycle hooks (`SessionStart`, `PreInvocation`, `PostInvocation`, `PostToolUse`, `Stop`); never reads or stores private thinking chains, tool arguments, or secrets.
  - Renderer windows cannot import Node.js or Electron APIs; all privileged actions pass through an explicit typed IPC allowlist.
  - Managed bridge sidecar only uses its inherited loopback address and CSRF token—no port scanning or credential harvesting.
  - Diagnostics are retained for 7 days, exported manually, and exclude message content.

## Download & Quick Start (Windows x64)

### Prebuilt Installer (Recommended)

[Download Gemini Pet v0.3.36 Windows x64 Installer & SHA-256](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)

1. Install **Google Antigravity Desktop** (launch it at least once) and install the [official Antigravity CLI (`agy`)](https://antigravity.google/docs/getting-started?tab=cli).
2. Extract `Gemini-Pet-0.3.36-Windows-x64.zip` completely, close Antigravity, double-click `Install.cmd`, and enter `Y` to confirm.
   - To verify bundle integrity before installing, run `Install.cmd --check` in the extracted folder.
   - First-time installation requires internet access to download and SHA-256-verify Python helper wheels (`pyside6_essentials==6.10.2`, `shiboken6==6.10.2`, `uiautomation==2.0.29`, `comtypes==1.4.17`).
3. Reopen Antigravity. The desktop pet launches automatically with the plugins and can also be opened from the Windows notification area (system tray).

> **Compatibility & Scope Notes**:
> - The prebuilt installer is intended for **first-time installation** on a Windows user profile without an existing Gemini Pet registration.
> - Background messaging, activity reading, single-choice prompts, command-permission quick replies, and the native companion backend are verified on **Antigravity 2.35.1**. On other desktop versions, available features adapt automatically based on `antigravity-bridge` capability checks.
> - The companion ("碎碎念") native mode requires binding your own local Antigravity project.

## Architecture & Plugins

This monorepo contains three versioned Antigravity plugins plus Windows release packaging tools:

| Component | Version | Stack | Responsibility |
| --- | --- | --- | --- |
| [`plugins/antigravity-bridge`](plugins/antigravity-bridge/) | `0.3.33` | TypeScript, Node.js 24, Python | Managed local sidecar, lifecycle hooks (`hooks.json`), capability detection, background chat, context candidates, project routing, typeface sync, and window navigation |
| [`plugins/gemini-desktop-pet`](plugins/gemini-desktop-pet/) | `0.3.25` | Electron 45, React 19, Radix UI, TypeScript | Desktop pet overlay, DirectComposition liquid-glass engine, tray & settings UI, notifications, mini quick-composer, companion small-talk & memory, hot-updater, and `pet-actions` MCP server (`dist/mcp.js`) |
| [`plugins/local-conversation-links`](plugins/local-conversation-links/) | `0.3.10` | Python, Bridge SDK | Per-user `agy-local://` URI scheme handler (`receive.py` / `broker.py`) delegating navigation to `antigravity-bridge` |
| [`tools/release/windows-setup`](tools/release/windows-setup/) | `0.3.36` | Node.js, Python, Batch | Portable Windows x64 installer entry (`Install.cmd`, `install.cjs`) and bundle builder (`build.py`) |

```text
Google Antigravity Desktop / CLI
  ├── Lifecycle Hooks ──────────► antigravity-bridge (Sidecar, typed loopback IPC)
  │                                  ▲            ▲
  ├── MCP (pet-actions) ────────► gemini-desktop-pet (Electron + React + Character Atlas)
  │                                               │
  └── agy-local:// URI ─────────► local-conversation-links (Python broker) ──┘
```

### MCP Tools (`gemini-desktop-pet_pet-actions`)

Configured in [`plugins/gemini-desktop-pet/mcp_config.json`](plugins/gemini-desktop-pet/mcp_config.json) (registered inside Antigravity as `gemini-desktop-pet_pet-actions`):

| Tool | Arguments | Behavior |
| --- | --- | --- |
| `list_actions` | `{}` | Returns the active character ID and all declared animation IDs (`apiVersion: 1`). |
| `play_action` | `{"actionId": "wave"}` | Plays a declared animation on the pet (e.g., `wave`, `celebrate`, `stretch`, `look`). Blocked automatically when waiting/error states take priority, during dragging, or when reduced motion is enabled. |

## Build & Test from Source

Requires **Node.js 24** (`>=24 <25`) on Windows. Build `antigravity-bridge` first—building `gemini-desktop-pet` automatically syncs the Bridge SDK.

```powershell
# 1. Build Antigravity Bridge
npm ci --prefix plugins/antigravity-bridge
npm run build --prefix plugins/antigravity-bridge

# 2. Build Gemini Desktop Pet (syncs Bridge SDK automatically)
npm ci --prefix plugins/gemini-desktop-pet
npm run build --prefix plugins/gemini-desktop-pet

# 3. Sync Bridge SDK into Local Conversation Links
node plugins/local-conversation-links/scripts/sync-bridge-sdk.cjs
```

### Type Checking & Unit Tests

```powershell
# Type-check & test antigravity-bridge
npm run check --prefix plugins/antigravity-bridge
npm test --prefix plugins/antigravity-bridge

# Type-check & test gemini-desktop-pet
npm run check --prefix plugins/gemini-desktop-pet
npm test --prefix plugins/gemini-desktop-pet

# Test local-conversation-links navigation queue (Python)
python -m unittest discover -s plugins/local-conversation-links/tests -v
```

> **Note on Rebuilding Release Archives**: Prebuilt installers and `.sha256` checksums are published in [GitHub Releases](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36). Packaging a frozen release archive with `tools/release/windows-setup/build.py` additionally requires that release's frozen candidate archive and acceptance proof records.

## FAQ

<details>
<summary><strong>Does Gemini Pet support macOS or Linux?</strong></summary>

No. The desktop pet, foreground/UI observation helpers (`uiautomation`, `comtypes`, `PySide6`), and `agy-local://` registry integration are built specifically for **Windows x64**.
</details>

<details>
<summary><strong>Does the pet read my private chain-of-thought or secrets?</strong></summary>

No. By design, `antigravity-bridge` and `gemini-desktop-pet` only consume public progress summaries, tool names, and observational lifecycle hooks. Private thinking text, tool arguments, and credentials are never read or saved.
</details>

<details>
<summary><strong>Why are some quick-reply or companion features disabled on another Antigravity version?</strong></summary>

Native capabilities are verified against shipped desktop fingerprints (verified for **Antigravity 2.35.1**). When running on another version, `antigravity-bridge` automatically degrades unverified native features to keep the installation safe rather than guessing UI coordinates or undocumented internals.
</details>

<details>
<summary><strong>Can I share an <code>agy-local://conversation/&lt;uuid&gt;</code> link with someone else?</strong></summary>

No. `agy-local://` links are strictly local deep links for your own Windows machine with `local-conversation-links` installed; they are not cloud URLs and do not accept prompts or extra query parameters.
</details>

## License

This project is licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Superboy234`). Bundled third-party runtimes (Node.js, Electron, Python) in the release ZIP carry their respective licenses inside the package `runtime` directory.
