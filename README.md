<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.webp">
  <img src="docs/media/hero-light.webp" width="100%" alt="Gemini Pet，Windows 桌寵，看她就知道 Antigravity 在忙什麼。紫色長髮的貓耳角色捧著一顆金色星星，活動卡片寫著「跑完測試，背景執行中」">
</picture>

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

<a href="docs/media/promo.mp4"><img src="docs/media/promo-preview.webp" width="100%" alt="角色站在活動卡片上捧著星星，視窗一扇扇經過、天色變暗，星光把她的影子大大映在牆上；卡片詢問是否允許執行 npm run test:e2e，點選「僅允許這次」後天亮，她繼續工作"></a>

<sub>點圖觀看完整影片（有聲）。主圖與影片中的對話、指令皆為示範資料。從桌面對既有對話送訊、回覆權限請求，僅限 Antigravity 2.35.1（見[版本支援](#antigravity-版本支援)）；在其他版本上，她只能察覺目前在 Antigravity 視窗中開啟的對話是否需要你決定。</sub>

## 核心特色

- **Electron 動畫桌面寵物（`gemini-desktop-pet`）**：
  - 內建多圖集平滑插畫角色 **Gemini · 紫星 0.3**（`gemini-purple`，包含 11 種狀態與動作：`idle`、`thinking`、`working`、`waiting`、`done`、`error`、`dragging`、`wave`、`celebrate`、`stretch`、`look`），支援固定腳底錨點、點擊壓扁回彈與粒子效果、精簡控制列模式、減少動畫選項，以及自訂角色包匯入。開啟「碎碎念」後，點擊頭部與身體會播放不同動作。
  - 以角色動畫即時呈現 Antigravity 公開工作狀態（待命、思考中、工作中、需要處理、完成、錯誤）。Windows 系統匣圖示提供顯示／隱藏與選單。
  - 在 Windows 11 以 `Windows.UI.Composition` 繪製液態玻璃底層（4 組透明度預設檔，預設經典 35%），其他情況改用 Acrylic 或 CSS 樣式。
  - 不必重開 Antigravity 即可熱重啟桌寵、從本機來源資料夾熱更新，或回滾到前一份備份。Antigravity 有開啟本機 DevTools 連接埠時，桌寵設定也會出現在它的設定頁。
- **對話通知與快速輸入（Mini Composer）**：
  - 針對「需要處理（`waiting`）」、「錯誤（`error`）」與「完成（`done`）」提供桌面卡片與可關閉的 Windows 系統通知。
  - 在快捷視窗對既有對話背景送訊（`chat.send`），在桌面卡片上回覆單選題（`question.answer`）與指令權限請求（`permission.answer`）。
  - 另實作了背景建立新對話、專案路由、`@` 提及、`/` 操作、瀏覽器上下文與檔案附件（每則訊息最多 5 個、合計 20 MiB，各格式另有上限）。
  - 通知以外的這些功能都要有對應 Antigravity 版本的驗收紀錄才會啟用，見[版本支援](#antigravity-版本支援)。
- **「碎碎念」陪伴互動與記憶（Companion）**：
  - 預設關閉的陪伴聊天模式，可設定三種個性（溫柔 `warm`、活潑 `playful`、安靜 `quiet`）、自訂角色指引、主動搭話間隔（30–240 分鐘）、每日上限（1–6 次）與安靜時段。
  - 內建本機記憶列表。把角色指引或記憶寫入已綁定專案的工作區規則，同樣需要驗收紀錄。
- **MCP 角色動作伺服器（`pet-actions`）**：
  - 提供本機 stdio MCP 伺服器（在 `mcp_config.json` 中的名稱為 `pet-actions`），開放 `list_actions` 與 `play_action({"actionId": "..."})` 工具，僅控制角色動畫畫格，不操作桌面、不核准權限。
- **本機對話深鏈結（`agy-local://`）**：
  - 透過 `local-conversation-links` 在目前 Windows 帳號註冊 `HKCU\Software\Classes\agy-local` 協定，支援 `agy-local://conversation/<小寫標準 UUID>` 與 `agy-local://new`。
  - 導航動作統一委派給 `antigravity-bridge` 精確核對對話 ID，嚴格拒絕包含提示詞、查詢參數、fragment 或 shell 參數的連結。
- **隱私與安全優先架構**：
  - 使用公開進度、公開回答、對話標題、工具名稱與生命週期 Hook（`SessionStart`、`PreInvocation`、`PostInvocation`、`PostToolUse`、`Stop`），不取用私有思考鏈，也不保存工具參數。只有三種情況會用到參數：取得 MCP 工具名稱、把等待核准的指令原文顯示在權限卡片上，以及顯示單選題的問題與選項。
  - 桌寵會把各對話的標題、最近一次公開回答與活動紀錄存在本機；啟用「碎碎念」時，另會保存該對話的訊息與回覆。
  - Renderer 畫面在沙箱中執行，不能直接使用 Node.js 或 Electron；特權操作都經由主行程逐視窗的 IPC 白名單。
  - Bridge 僅使用受管理 Sidecar 自身繼承的 loopback 位址與 CSRF 權杖，不掃描埠號或其他程序環境。
  - 診斷紀錄保留 7 天且不含對話訊息內容，桌寵的部分可手動匯出。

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
> - 安裝程式可在其他 Antigravity 版本上使用，但互動功能只在驗收過的版本啟用，見下一節。
> - `antigravity-bridge` 含有生命週期 Hook，Antigravity 啟用插件時可能要求你先審查。各 Hook 的用途列在[該插件的說明](plugins/antigravity-bridge/README.md#hooks)。
> - 「碎碎念」原生後端需另外綁定你自己的本機 Antigravity 專案，目前沒有綁定介面。

### Antigravity 版本支援

Bridge 以 Antigravity 程式檔的雜湊辨識版本。背景送訊這類功能只有在該版本附有驗收紀錄時才啟用。本倉庫的打包工具目前只附 **2.35.1** 的紀錄。

| 功能 | 2.35.1 | 其他版本（包含更新的版本） |
| --- | --- | --- |
| 角色動畫、「完成」與「錯誤」通知、`pet-actions` 工具 | 可用 | 可用，不檢查版本 |
| 「需要處理」通知 | 可用 | 只能偵測 Antigravity 視窗中目前開啟的對話 |
| 開啟與切換對話視窗 | 可用 | 不因版本停用，但未逐版驗收，可能找不到收合專案內的對話 |
| 對既有對話送訊、活動讀取、單選回覆、指令權限回覆 | 可用 | 停用 |
| 「碎碎念」的原生對話 | 有紀錄，但必須自行在 Bridge 資料夾建立綁定檔 `companion-scope.json`；安裝程式與桌寵目前沒有綁定介面 | 停用 |
| 背景建立新對話、專案路由、`@`、`/`、瀏覽器上下文、檔案附件、字型同步 | 紀錄未涵蓋，停用 | 停用 |
| 「碎碎念」的角色指引、記憶寫入工作區規則、主動搭話，以及點擊頭／身時的回話 | 紀錄未涵蓋，停用。角色指引請留空，填寫後原生對話會送不出訊息 | 停用 |

- 功能停用時，桌寵會隱藏入口，或只顯示目前無法回覆或建立對話，不會說明是版本的關係。「主動搭話」的設定仍可調整，但不會生效。
- **Antigravity 更新後，驗收紀錄就不再相符**，需要紀錄的功能會停用。紀錄只在首次安裝時寫入，而且當下的 Antigravity 必須是 2.35.1；安裝程式不接受已安裝過的帳號，桌寵的熱更新也不會更新紀錄。
- 程式也能辨識 2.29.0、2.30.0、2.31.0、2.31.2、2.32.1 與 2.34.0，但打包工具不附這些版本的紀錄。

## 系統架構與插件導覽

本倉庫包含三個具語意版本的 Antigravity 插件與 Windows 安裝打包工具：

| 元件 | 版本 | 技術棧 | 職責 |
| --- | --- | --- | --- |
| [`plugins/antigravity-bridge`](plugins/antigravity-bridge/) | `0.3.33` | TypeScript、Node.js 24、Python | 受管理本機 Sidecar、生命週期 Hooks（`hooks.json`）、原生能力檢查、背景送訊、上下文候選、專案路由、字型同步與視窗導航 |
| [`plugins/gemini-desktop-pet`](plugins/gemini-desktop-pet/) | `0.3.25` | Electron 45、React 19、Radix UI、TypeScript | 桌面寵物透明視窗、液態玻璃底層、系統匣與設定面板、對話通知、快速輸入視窗、碎碎念與記憶管理、熱更新與 `pet-actions` MCP 伺服器（`dist/mcp.js`） |
| [`plugins/local-conversation-links`](plugins/local-conversation-links/) | `0.3.10` | Python、Bridge SDK | 處理 `agy-local://` 對話連結（`receive.py`／`broker.py`），並將視窗導航委派給 `antigravity-bridge` |
| [`tools/release/windows-setup`](tools/release/windows-setup/) | `0.3.35` | Node.js、Python、Batch | 可攜式 Windows x64 安裝入口（`Install.cmd`、`install.cjs`）與封存打包工具（`build.py`）。倉庫內是 0.3.35 的快照，不能用來重打 0.3.36 |

```text
Google Antigravity 桌面版 / CLI
  ├── 生命週期 Hooks ────────────► antigravity-bridge（Sidecar，版本化本機 IPC）
  │                                  ▲            ▲
  ├── MCP（pet-actions）────────► gemini-desktop-pet（Electron + React + 角色圖集）
  │                                               │
  └── agy-local:// 深鏈結 ──────► local-conversation-links（Python broker）──┘
```

### MCP 角色動作工具（`pet-actions`）

定義於 [`plugins/gemini-desktop-pet/mcp_config.json`](plugins/gemini-desktop-pet/mcp_config.json)：

| 工具名稱 | 參數格式 | 功能說明 |
| --- | --- | --- |
| `list_actions` | `{}` | 查詢目前角色 ID 與所有已宣告支援的動作清單（`apiVersion: 1`）。 |
| `play_action` | `{"actionId": "wave"}` | 播放已宣告的角色動畫（例如 `wave`、`celebrate`、`stretch`、`look`）。有待處理／錯誤狀態、正在拖曳、另一個動作播放中、桌寵隱藏、使用精簡控制列或開啟「減少動畫」時不會播放，並回傳 MCP 錯誤說明原因。 |

## 從原始碼建置與測試

需要 Windows 上的 **Node.js 24**（`>=24 <25`）。請先建置 `antigravity-bridge`，建置 `gemini-desktop-pet` 時會自動同步 Bridge SDK。

倉庫不含 `dist/`，Hook 與 Sidecar 的啟動設定也由安裝程式填入，所以插件資料夾不能直接拿去 `agy plugin install`。以下步驟供開發與測試使用，一般使用請下載安裝包。

> 請把倉庫放在路徑不含 `&` 的資料夾，否則 Windows 上的建置與測試指令會失敗。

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
# Antigravity Bridge 型別檢查與測試（npm test 會先建置）
npm run check --prefix plugins/antigravity-bridge
npm test --prefix plugins/antigravity-bridge

# Gemini Desktop Pet 測試與型別檢查（型別檢查需要建置時同步的 Bridge SDK，所以排在後面）
npm test --prefix plugins/gemini-desktop-pet
npm run check --prefix plugins/gemini-desktop-pet

# Local Conversation Links 導航佇列測試（Python）
python -m unittest discover -s plugins/local-conversation-links/tests -v
```

同一組指令會在 [GitHub Actions](.github/workflows/ci.yml) 的 `windows-latest` 上執行。

> **關於重打封存安裝包**：預建安裝包與 `.sha256` 校驗檔放在 [GitHub Releases](https://github.com/Superboy234/Antigravity-Pet/releases/tag/v0.3.36)。安裝入口與打包工具原始碼位於 [`tools/release/windows-setup`](tools/release/windows-setup/)，是 0.3.35 發行時的版本；重新打包另需當時的凍結候選檔、執行環境與驗收紀錄，這些都不在倉庫中。

## 常見問題（FAQ）

<details>
<summary><strong>是否支援 macOS 或 Linux？</strong></summary>

不支援。桌面寵物、視窗偵測與導航輔助腳本（`uiautomation`、`comtypes`），以及 `agy-local://` 的協定註冊與連結代理，皆專為 **Windows x64** 實作。
</details>

<details>
<summary><strong>桌寵會讀取我的私有思考鏈或密鑰嗎？</strong></summary>

不會。`antigravity-bridge` 與 `gemini-desktop-pet` 使用公開進度、公開回答、對話標題、待回覆的單選題、工具名稱與生命週期事件，不取用私有思考鏈，也不收集憑證。等待核准的指令原文會顯示在權限卡片上，但桌寵不保存。對話標題、公開回答與活動紀錄存在本機的桌寵資料夾（啟用「碎碎念」時還有該對話的訊息與回覆），匯出的診斷檔不含訊息內容。
</details>

<details>
<summary><strong>為什麼在其他 Antigravity 版本上部分快捷功能無法使用？</strong></summary>

背景送訊、活動讀取、單選與權限回覆、「碎碎念」等功能需要該版本的驗收紀錄，目前只附 **Antigravity 2.35.1**。在其他版本下 Bridge 會停用這些功能，不會猜測未驗證的介面。逐項狀態見[版本支援](#antigravity-版本支援)。
</details>

<details>
<summary><strong><code>agy-local://conversation/&lt;UUID&gt;</code> 可以分享給別人嗎？</strong></summary>

不行。此深鏈結僅適用本機已安裝 `local-conversation-links` 的 Windows 環境，並非雲端網址，也不接受 prompt 或額外查詢參數。
</details>

## 授權資訊

本專案以 [MIT License](LICENSE) 授權釋出（`Copyright (c) 2026 Superboy234`）。Release 預建安裝包內含的 Node.js、Electron 與 Python 執行環境，其第三方授權文件置於安裝包的 `runtime` 目錄中。
