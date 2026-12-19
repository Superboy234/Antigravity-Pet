<div align="center">

<img src="plugins/gemini-desktop-pet/assets/preview.png" alt="Gemini Pet 桌寵角色預覽" width="144" />

# Gemini Pet（`Antigravity-Pet`）

**繁體中文** | [English](README.en.md)

**專為 Windows 上 Google Antigravity 打造的桌面寵物、AI 陪伴互動與 `agy-local://` 本機對話深鏈結插件套件。**

[![Release](https://img.shields.io/github/v/release/Superboy234/Antigravity-Pet)](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?logo=windows)](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)](plugins/antigravity-bridge/package.json)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](plugins/gemini-desktop-pet/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](plugins/gemini-desktop-pet/package.json)
[![Python](https://img.shields.io/badge/Python-Windows%20Broker-3776AB?logo=python&logoColor=white)](plugins/local-conversation-links/plugin.json)

</div>

> **English Summary**: **Gemini Pet (`Antigravity-Pet`)** is a Windows x64 desktop pet, companion, and local deep-link plugin suite for **Google Antigravity** built with Electron, React, TypeScript, MCP, and Python. It combines `antigravity-bridge`, `gemini-desktop-pet`, and `local-conversation-links` for live public task notifications, quick background messaging, companion small-talk, MCP character animation tools, and safe `agy-local://` conversation navigation. See [README.en.md](README.en.md) for the full English documentation.

---

## 專案簡介

**Gemini Pet** 是運行於 Windows x64 的 **Google Antigravity** 桌面寵物與本機輔助套件。它由三個協同運作的官方格式插件組成——受管理的本機橋接服務（Bridge）、基於 Electron 與 MCP 的桌面寵物介面，以及 `agy-local://` 本機對話連結代理——在不讀取私有思考鏈、不掃描系統憑證的前提下，提供對話狀態通知、快速送訊、角色動畫互動與一鍵切回本機對話的能力。

## 核心特色

- **Electron 動畫桌面寵物（`gemini-desktop-pet`）**：
  - 內建多圖集平滑插畫角色 **Gemini · 紫星 0.3**（`gemini-purple`，包含 11 種狀態與動作：`idle`、`thinking`、`working`、`waiting`、`done`、`error`、`dragging`、`wave`、`celebrate`、`stretch`、`look`），支援固定腳底錨點、頭／身點擊互動區、點擊壓扁回彈與粒子效果、精簡控制列模式、減少動畫選項，以及自訂角色包匯入。
  - 即時在桌面與 Windows 系統匣呈現 Antigravity 公開工作狀態（待命、思考中、工作中、需要處理、完成、錯誤）。
  - 內建純 GPU DirectComposition 液態玻璃引擎（提供 4 組透明度預設檔，預設經典 35%）、極簡同心圓單藥丸工具列與精修單線圖標，並支援整合至 Antigravity 原生設定頁與背景免重啟熱更新／熱重啟／回滾。
- **對話通知與快速輸入（Mini Composer）**：
  - 針對「需要處理（`waiting`）」、「錯誤（`error`）」與「完成（`done`）」提供桌面卡片與 Windows 系統通知。
  - 支援在桌寵快捷視窗直接背景送訊（`chat.create`／`chat.send`）、切換專案路由、輸入 `@` 提及與 `/` 操作、引用瀏覽器上下文，並可拖放或貼上檔案附件（每則訊息最多 5 個附件、合計 20 MiB）。
  - 於已驗收的 Antigravity 版本支援單選題回覆（`question.answer`）與指令權限快捷選項（`permission.answer`）。
- **「碎碎念」陪伴互動與記憶（Companion）**：
  - 可選開啟的陪伴聊天模式，支援三種個性（溫柔 `warm`、活潑 `playful`、安靜 `quiet`）、自訂角色指引、主動搭話間隔（30–240 分鐘）、每日上限（1–6 次）與安靜時段設定。
  - 內建本機記憶列表，並可選擇同步記憶至已綁定的 Antigravity 專案工作區規則。
- **MCP 角色動作伺服器（`pet-actions`）**：
  - 提供本機 stdio MCP 伺服器（在 Antigravity 內註冊為 `gemini-desktop-pet_pet-actions`），開放 `list_actions` 與 `play_action({"actionId": "..."})` 工具，僅控制角色動畫畫格，不操作桌面、不核准權限。
- **本機對話深鏈結（`agy-local://`）**：
  - 透過 `local-conversation-links` 在目前 Windows 帳號註冊 `HKCU\Software\Classes\agy-local` 協定，支援 `agy-local://conversation/<小寫標準 UUID>` 與 `agy-local://new`。
  - 導航動作統一委派給 `antigravity-bridge` 精確核對對話 ID，嚴格拒絕包含提示詞、查詢參數、fragment 或 shell 參數的連結。
- **隱私與安全優先架構**：
  - 僅訂閱公開進度、工具名稱與生命週期 Hook（`SessionStart`、`PreInvocation`、`PostInvocation`、`PostToolUse`、`Stop`），絕不讀取或保存私有思考鏈、工具參數或密鑰。
  - Renderer 畫面不得直接載入 Node.js 或 Electron，所有特權操作均走主行程白名單版本化 IPC。
  - Bridge 僅使用受管理 Sidecar 自身繼承的 loopback 位址與 CSRF 權杖，不掃描埠號或其他程序環境。
  - 診斷資料保留 7 天、僅供手動匯出，且不含對話訊息內容。

## 下載與安裝（Windows x64）

### 預建安裝包（建議使用）

[下載 Gemini Pet 0.3.36 Windows x64 安裝包與 SHA-256 校驗檔](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)

1. 先安裝並開啟一次 **Google Antigravity 桌面版**，並安裝[官方 Antigravity CLI（`agy`）](https://antigravity.google/docs/getting-started?tab=cli)。
2. 將 `Gemini-Pet-0.3.36-Windows-x64.zip` 完整解壓，關閉 Antigravity，雙擊 `Install.cmd` 並輸入 `Y` 確認。
   - 若想在安裝前先驗證安裝包完整性，可在解壓資料夾執行 `Install.cmd --check`。
   - 首次安裝需要網路連線，以便從 PyPI 下載並以 SHA-256 校驗 Python 元件（`pyside6_essentials==6.10.2`、`shiboken6==6.10.2`、`uiautomation==2.0.29`、`comtypes==1.4.17`）。
3. 安裝完成後重開 Antigravity。桌寵會隨插件自動啟動，也可從 Windows 通知區（系統匣）開啟。

> **版本相容與使用說明**：
> - 此安裝包供**首次安裝**使用；已安裝過 Gemini Pet 的 Windows 帳號請沿用原本的更新方式。
> - 背景送訊、活動讀取、單選、指令權限快捷回覆與碎碎念原生後端的驗收版本為 **Antigravity 2.35.1**；其他桌面版本會依 `antigravity-bridge` 的相容狀態自動顯示可用功能。
> - 「碎碎念」原生後端需另外綁定你自己的本機 Antigravity 專案。

## 系統架構與插件導覽

本倉庫包含三個具語意版本的 Antigravity 插件與 Windows 安裝打包工具：

| 元件 | 版本 | 技術棧 | 職責 |
| --- | --- | --- | --- |
| [`plugins/antigravity-bridge`](plugins/antigravity-bridge/) | `0.3.33` | TypeScript、Node.js 24、Python | 受管理本機 Sidecar、生命週期 Hooks（`hooks.json`）、原生能力檢查、背景送訊、上下文候選、專案路由、字型同步與視窗導航 |
| [`plugins/gemini-desktop-pet`](plugins/gemini-desktop-pet/) | `0.3.25` | Electron 45、React 19、Radix UI、TypeScript | 桌面寵物透明視窗、DirectComposition 液態玻璃引擎、系統匣與設定面板、對話通知、快速輸入視窗、碎碎念與記憶管理、熱更新與 `pet-actions` MCP 伺服器（`dist/mcp.js`） |
| [`plugins/local-conversation-links`](plugins/local-conversation-links/) | `0.3.10` | Python、Bridge SDK | 處理 `agy-local://` 對話連結（`receive.py`／`broker.py`），並將視窗導航委派給 `antigravity-bridge` |
| [`tools/release/windows-setup`](tools/release/windows-setup/) | `0.3.36` | Node.js、Python、Batch | 可攜式 Windows x64 安裝入口（`Install.cmd`、`install.cjs`）與封存打包工具（`build.py`） |

```text
Google Antigravity 桌面版 / CLI
  ├── 生命週期 Hooks ────────────► antigravity-bridge（Sidecar，版本化本機 IPC）
  │                                  ▲            ▲
  ├── MCP（pet-actions）────────► gemini-desktop-pet（Electron + React + 角色圖集）
  │                                               │
  └── agy-local:// 深鏈結 ──────► local-conversation-links（Python broker）──┘
```

### MCP 角色動作工具（`gemini-desktop-pet_pet-actions`）

定義於 [`plugins/gemini-desktop-pet/mcp_config.json`](plugins/gemini-desktop-pet/mcp_config.json)（於 Antigravity 中實際工具伺服器名稱為 `gemini-desktop-pet_pet-actions`）：

| 工具名稱 | 參數格式 | 功能說明 |
| --- | --- | --- |
| `list_actions` | `{}` | 查詢目前角色 ID 與所有已宣告支援的動作清單（`apiVersion: 1`）。 |
| `play_action` | `{"actionId": "wave"}` | 播放已宣告的角色動畫（例如 `wave`、`celebrate`、`stretch`、`look`）。當有待處理／錯誤狀態、正在拖曳或開啟「減少動畫」時會自動避讓。 |

## 從原始碼建置與測試

需要 Windows 上的 **Node.js 24**（`>=24 <25`）。請先建置 `antigravity-bridge`，建置 `gemini-desktop-pet` 時會自動同步 Bridge SDK。

```powershell
# 1. 建置 Antigravity Bridge
npm ci --prefix plugins/antigravity-bridge
npm run build --prefix plugins/antigravity-bridge

# 2. 建置 Gemini Desktop Pet（自動同步 Bridge SDK）
npm ci --prefix plugins/gemini-desktop-pet
npm run build --prefix plugins/gemini-desktop-pet

# 3. 同步 Bridge SDK 至 Local Conversation Links
node plugins/local-conversation-links/scripts/sync-bridge-sdk.cjs
```

### 型別檢查與單元測試

```powershell
# Antigravity Bridge 型別檢查與測試
npm run check --prefix plugins/antigravity-bridge
npm test --prefix plugins/antigravity-bridge

# Gemini Desktop Pet 型別檢查與測試
npm run check --prefix plugins/gemini-desktop-pet
npm test --prefix plugins/gemini-desktop-pet

# Local Conversation Links 導航佇列測試（Python）
python -m unittest discover -s plugins/local-conversation-links/tests -v
```

> **關於重打封存安裝包**：預建安裝包與 `.sha256` 校驗檔放在 [GitHub Releases](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)。安裝入口與打包工具原始碼位於 [`tools/release/windows-setup`](tools/release/windows-setup/)，若要重新打包封存版，另需該版本的凍結候選檔與驗收紀錄。

## 常見問題（FAQ）

<details>
<summary><strong>是否支援 macOS 或 Linux？</strong></summary>

不支援。本套件的視窗偵測與導航輔助腳本（`uiautomation`、`comtypes`、`PySide6`）及 `agy-local://` 登錄檔協定註冊皆專為 **Windows x64** 實作。
</details>

<details>
<summary><strong>桌寵會讀取我的私有思考鏈或密鑰嗎？</strong></summary>

不會。`antigravity-bridge` 與 `gemini-desktop-pet` 僅接收公開進度、工具名稱與觀測型生命週期事件，不讀取或保存私有思考鏈、工具參數與憑證，手動匯出的診斷檔也不含訊息內容。
</details>

<details>
<summary><strong>為什麼在其他 Antigravity 版本上部分快捷功能無法使用？</strong></summary>

原生互動能力須核對出貨版本指紋與實測驗證（目前完整驗收版本為 **Antigravity 2.35.1**）。在其他桌面版本下，Bridge 會依相容狀態自動降級未驗證的原生功能，避免盲目操作介面造成誤觸。
</details>

<details>
<summary><strong><code>agy-local://conversation/&lt;UUID&gt;</code> 可以分享給別人嗎？</strong></summary>

不行。此深鏈結僅適用本機已安裝 `local-conversation-links` 的 Windows 環境，並非雲端網址，也不接受 prompt 或額外查詢參數。
</details>

## 授權資訊

本專案以 [MIT License](LICENSE) 授權釋出（`Copyright (c) 2026 Superboy234`）。Release 預建安裝包內含的 Node.js、Electron 與 Python 執行環境，其第三方授權文件皆置於安裝包的 `runtime` 目錄中。
