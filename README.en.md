<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.webp">
  <img src="docs/media/hero-light.webp" width="100%" alt="Gemini Pet, a desktop pet for Windows: one look at her tells you what Antigravity is doing. A cat-eared character with long purple hair holds a gold star; an activity card says, in Chinese, that the tests are running in the background">
</picture>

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

> **繁體中文摘要**：**Gemini Pet（Antigravity-Pet）** 是專為 Windows 上 **Google Antigravity** 打造的開源桌面寵物與本機插件套件（基於 Electron、React、TypeScript、MCP 與 Python）。套件由 `antigravity-bridge`、`gemini-desktop-pet` 與 `local-conversation-links` 三個插件協同運作，提供即時對話通知、對既有對話快速送訊、單選與指令權限快捷回覆、「碎碎念」陪伴互動、MCP 角色動作工具，以及本機 `agy-local://` 對話深鏈結導航；部分功能只在驗收過的 Antigravity 版本啟用。完整中文文件請參閱 [README.md](README.md)。

---

## Overview

**Gemini Pet** brings a lightweight, privacy-conscious desktop companion to **Google Antigravity** on Windows x64. Rather than scraping private reasoning or running intrusive background scanners, it pairs three coordinated Antigravity plugins—a managed local bridge, an Electron desktop pet with an MCP character-action server, and a local `agy-local://` URI protocol handler—so you can monitor public agent progress, reply quickly, interact with an animated character, and jump straight back into local conversations.

<a href="docs/media/promo.mp4"><img src="docs/media/promo-preview.webp" width="100%" alt="The character stands on an activity card and holds a star. Windows pass, night falls, and the star throws her large shadow on the wall. The card asks, in Chinese, whether npm run test:e2e may run; after a click on &quot;allow once&quot; morning comes and she goes on working"></a>

<sub>Click to watch the full film with sound. The conversations and commands in the banner and the film are sample data. Sending a message to an existing conversation and answering permission requests from the desktop work only on Antigravity 2.35.1 (see [version support](#antigravity-version-support)). On other versions she notices a pending decision only in the conversation that is open in the Antigravity window.</sub>

## Key Features

- **Animated Electron Desktop Pet (`gemini-desktop-pet`)**:
  - Ships with the multi-atlas smooth character pack **Gemini · 紫星 0.3** (`gemini-purple`, 11 animations: `idle`, `thinking`, `working`, `waiting`, `done`, `error`, `dragging`, `wave`, `celebrate`, `stretch`, `look`), fixed foot anchor, click squish/particles, mini toolbar mode, reduced-motion toggle, and custom character pack import. With companion mode on, clicking the head and the body plays different animations.
  - Reflects live public Antigravity task states (`idle`, `thinking`, `working`, `waiting`, `done`, `error`) as character animations on your desktop. The Windows tray icon offers show/hide and a menu.
  - Draws a liquid-glass underlay with `Windows.UI.Composition` on Windows 11 (4 transparency presets, Classic 35% by default) and falls back to Acrylic or CSS elsewhere.
  - Hot-restarts the pet, hot-updates it from a local source folder, or rolls back to the previous backup without restarting Antigravity. The pet settings also appear inside Antigravity Settings when Antigravity exposes its local DevTools port.
- **Live Conversation Notifications & Quick Input**:
  - Desktop cards and Windows system notifications (can be turned off) for `waiting`, `error`, and `done` events.
  - Floating mini composer that sends background follow-ups to an existing conversation (`chat.send`), and desktop cards with quick answers for single-choice questions (`question.answer`) and command permission prompts (`permission.answer`).
  - Also implemented: creating conversations in the background, project routing, `@` mentions, `/` operations, browser context, and file attachments (up to 5 files and 20 MiB in total per message, with lower limits for some formats).
  - Apart from notifications, each of these is enabled only where a verification record exists for your Antigravity version. See [Antigravity version support](#antigravity-version-support).
- **Companion Small-Talk & Memory ("碎碎念")**:
  - Companion mode, off by default, with selectable personality tones (`warm`, `playful`, `quiet`), custom persona instructions, proactive check-in intervals (30–240 min), daily limits (1–6/day), and quiet hours.
  - A local memory list. Writing the persona or the memory into a workspace rule of the bound project also needs a verification record.
- **MCP Character Action Server (`pet-actions`)**:
  - Exposes a local stdio MCP server (named `pet-actions` in `mcp_config.json`) with `list_actions` and `play_action({"actionId": "..."})`, allowing Antigravity agents to trigger declared animations only—without touching the desktop or approving permissions.
- **Local Deep Links (`agy-local://`)**:
  - Registers the per-user Windows URL protocol `agy-local://conversation/<lowercase-UUID>` and `agy-local://new` under `HKCU\Software\Classes\agy-local`.
  - Delegates safe window focus and exact conversation navigation to `antigravity-bridge`, strictly rejecting prompts, query strings, fragments, or shell parameters.
- **Privacy & Security by Design**:
  - Uses public progress, public answers, conversation titles, tool names, and lifecycle hooks (`SessionStart`, `PreInvocation`, `PostInvocation`, `PostToolUse`, `Stop`); does not use private thinking and does not store tool arguments. Arguments are used in three cases only: to get the name of an MCP tool, to show the text of a command that is waiting for approval on its permission card, and to show the question and options of a single-choice question.
  - The pet stores the title, the latest public answer and the activity history of each conversation on your machine. Companion mode also stores the messages and replies of its own conversation.
  - Renderer windows are sandboxed and cannot use Node.js or Electron directly; privileged actions pass through a per-window IPC allowlist in the main process.
  - Managed bridge sidecar only uses its inherited loopback address and CSRF token—no port scanning or credential harvesting.
  - Diagnostic logs are kept for 7 days and exclude message content; those of the pet can be exported manually.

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
> - The installer works with other Antigravity versions, but interactive features are enabled only on verified ones; see the next section.
> - `antigravity-bridge` contains lifecycle hooks, so Antigravity may ask you to review the plugin when it is enabled. [Its README](plugins/antigravity-bridge/README.md#hooks) lists what each hook does.
> - The companion ("碎碎念") native mode requires binding your own local Antigravity project; there is no interface for this yet.

### Antigravity Version Support

The bridge identifies Antigravity by the hash of its program files. Features such as background messaging are enabled only when a verification record for that version is present. The packaging tools in this repository currently ship a record for **2.35.1** only.

| Feature | 2.35.1 | Any other version, including newer ones |
| --- | --- | --- |
| Character animation, `done` and `error` notifications, `pet-actions` tools | Available | Available, no version check |
| `waiting` notifications | Available | Detected only for the conversation currently open in the Antigravity window |
| Opening and focusing conversations | Available | Not disabled by version, but not verified per version; conversations inside a collapsed project may not be found |
| Messages to existing conversations, activity reading, single-choice answers, command permission answers | Available | Disabled |
| Native companion conversation | In the record, but you must create the binding file `companion-scope.json` in the bridge data folder yourself; neither the installer nor the pet has a way to do it yet | Disabled |
| Creating conversations in the background, project routing, `@`, `/`, browser context, file attachments, typeface sync | Not in the record, disabled | Disabled |
| Companion persona instructions, memory written to a workspace rule, proactive messages, replies to clicks on the head or body | Not in the record, disabled. Leave the persona instructions empty: native messages are rejected when they are filled in | Disabled |

- When a feature is disabled, the pet hides its entry or only says that it cannot reply or create a conversation, without naming the version as the cause. The proactive-message settings can still be changed but have no effect.
- **After an Antigravity update the record no longer matches**, and the features that need it are disabled. The record is written only during first-time installation, and only if Antigravity is 2.35.1 at that moment. The installer does not accept accounts that already have Gemini Pet, and the pet's hot update does not change the record.
- The code also recognises 2.29.0, 2.30.0, 2.31.0, 2.31.2, 2.32.1 and 2.34.0, but the packaging tools include no records for them.

## Architecture & Plugins

This monorepo contains three versioned Antigravity plugins plus Windows release packaging tools:

| Component | Version | Stack | Responsibility |
| --- | --- | --- | --- |
| [`plugins/antigravity-bridge`](plugins/antigravity-bridge/) | `0.3.33` | TypeScript, Node.js 24, Python | Managed local sidecar, lifecycle hooks (`hooks.json`), capability detection, background chat, context candidates, project routing, typeface sync, and window navigation |
| [`plugins/gemini-desktop-pet`](plugins/gemini-desktop-pet/) | `0.3.25` | Electron 45, React 19, Radix UI, TypeScript | Desktop pet overlay, liquid-glass underlay, tray & settings UI, notifications, mini quick-composer, companion small-talk & memory, hot-updater, and `pet-actions` MCP server (`dist/mcp.js`) |
| [`plugins/local-conversation-links`](plugins/local-conversation-links/) | `0.3.10` | Python, Bridge SDK | Per-user `agy-local://` URI scheme handler (`receive.py` / `broker.py`) delegating navigation to `antigravity-bridge` |
| [`tools/release/windows-setup`](tools/release/windows-setup/) | `0.3.35` | Node.js, Python, Batch | Portable Windows x64 installer entry (`Install.cmd`, `install.cjs`) and bundle builder (`build.py`). The repository holds the 0.3.35 snapshot, which cannot rebuild 0.3.36 |

```text
Google Antigravity Desktop / CLI
  ├── Lifecycle Hooks ──────────► antigravity-bridge (Sidecar, versioned local IPC)
  │                                  ▲            ▲
  ├── MCP (pet-actions) ────────► gemini-desktop-pet (Electron + React + Character Atlas)
  │                                               │
  └── agy-local:// URI ─────────► local-conversation-links (Python broker) ──┘
```

### MCP Tools (`pet-actions`)

Configured in [`plugins/gemini-desktop-pet/mcp_config.json`](plugins/gemini-desktop-pet/mcp_config.json):

| Tool | Arguments | Behavior |
| --- | --- | --- |
| `list_actions` | `{}` | Returns the active character ID and all declared animation IDs (`apiVersion: 1`). |
| `play_action` | `{"actionId": "wave"}` | Plays a declared animation on the pet (e.g., `wave`, `celebrate`, `stretch`, `look`). Refused with an MCP error that gives the reason while a waiting/error state is shown, during dragging, while another action plays, when the pet is hidden or in mini toolbar mode, or when reduced motion is enabled. |

## Build & Test from Source

Requires **Node.js 24** (`>=24 <25`) on Windows. Build `antigravity-bridge` first—building `gemini-desktop-pet` automatically syncs the Bridge SDK.

The repository does not contain `dist/`, and the installer fills in the hook and sidecar launch settings, so the plugin folders cannot be passed to `agy plugin install` as they are. The steps below are for development and testing; use the prebuilt installer otherwise.

> Keep the checkout in a folder whose path does not contain `&`; the build and test scripts fail there on Windows.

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
# Type-check & test antigravity-bridge (npm test builds first)
npm run check --prefix plugins/antigravity-bridge
npm test --prefix plugins/antigravity-bridge

# Test & type-check gemini-desktop-pet (the type check needs the Bridge SDK copied by the build, so it comes second)
npm test --prefix plugins/gemini-desktop-pet
npm run check --prefix plugins/gemini-desktop-pet

# Test local-conversation-links navigation queue (Python)
python -m unittest discover -s plugins/local-conversation-links/tests -v
```

[GitHub Actions](.github/workflows/ci.yml) runs the same commands on `windows-latest`.

> **Note on Rebuilding Release Archives**: Prebuilt installers and `.sha256` checksums are published in [GitHub Releases](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36). `tools/release/windows-setup` is the version used for 0.3.35; rebuilding an archive with its `build.py` also needs the frozen candidate files, runtimes and verification records of that release, which are not in this repository.

## FAQ

<details>
<summary><strong>Does Gemini Pet support macOS or Linux?</strong></summary>

No. The desktop pet, the UI observation and navigation helpers (`uiautomation`, `comtypes`), and the `agy-local://` registry integration and link broker are built specifically for **Windows x64**.
</details>

<details>
<summary><strong>Does the pet read my private chain-of-thought or secrets?</strong></summary>

No. `antigravity-bridge` and `gemini-desktop-pet` use public progress, public answers, conversation titles, pending single-choice questions, tool names, and lifecycle events. They do not use private thinking or collect credentials. The text of a command waiting for approval is shown on its permission card but not stored by the pet. Titles, public answers and activity history are stored in the local pet data folder (with companion mode on, also the messages and replies of its own conversation); exported diagnostics contain no message content.
</details>

<details>
<summary><strong>Why are some quick-reply or companion features disabled on another Antigravity version?</strong></summary>

Background messages, activity reading, single-choice and permission answers, and the companion need a verification record for that version, and only **Antigravity 2.35.1** has one. On any other version the bridge disables them instead of guessing at unverified interfaces. See [Antigravity version support](#antigravity-version-support) for the list.
</details>

<details>
<summary><strong>Can I share an <code>agy-local://conversation/&lt;uuid&gt;</code> link with someone else?</strong></summary>

No. `agy-local://` links are strictly local deep links for your own Windows machine with `local-conversation-links` installed; they are not cloud URLs and do not accept prompts or extra query parameters.
</details>

## License

This project is licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Superboy234`). Bundled third-party runtimes (Node.js, Electron, Python) in the release ZIP carry their respective licenses inside the package `runtime` directory.
