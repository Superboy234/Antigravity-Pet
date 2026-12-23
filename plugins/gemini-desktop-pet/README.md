# gemini-desktop-pet

Gemini Pet 的桌面寵物本體：Electron 視窗、設定面板、通知卡片、快速輸入、「碎碎念」陪伴模式，以及 `pet-actions` MCP 伺服器。

*The desktop pet itself: Electron windows, settings, notification cards, mini composer, companion mode and the `pet-actions` MCP server. See the [English README](../../README.en.md) for the overview.*

安裝與各 Antigravity 版本的可用功能請看[主要說明](../../README.md)。

## 目錄

| 路徑 | 內容 |
| --- | --- |
| `src/main.ts`、`src/preload.ts` | Electron 主行程與 preload |
| `src/host.ts` | 由 Antigravity 啟動的監督程式，負責啟動、熱重啟、熱更新與回滾桌寵 |
| `src/renderer.tsx`、`src/*-view.tsx` | React 介面 |
| `src/companion/` | 「碎碎念」的對話、記憶與排程 |
| `src/mcp.ts` | `pet-actions` MCP 伺服器 |
| `src/tests/` | 單元測試 |
| `ui/` | HTML、CSS，以及顯示在 Antigravity 設定頁中的面板 |
| `assets/` | 角色資料、圖集與圖示 |
| `platform/win/` | 液態玻璃底層程式與原始碼；npm 指令不會重新編譯它 |
| `scripts/` | 建置、實機驗收與角色素材工具 |

## 開發

需要 Node.js 24，且要先建置隔壁的 [`antigravity-bridge`](../antigravity-bridge/)，因為建置時會從它的 `dist/` 複製 Bridge SDK。單元測試以 Node 代替 Electron，不會開啟視窗。

```powershell
npm ci
npm test        # 建置並執行單元測試
npm run check   # 型別檢查；需要建置時複製的 SDK，所以排在 npm test 之後
```

| 指令 | 作用 |
| --- | --- |
| `npm start` | 以測試模式開啟桌寵，資料放在 `.dev-data/`，預設不連線 Bridge。需先建置，並以 `GEMINI_PET_ELECTRON` 指定 Electron 執行檔（`npm ci` 不會下載它） |
| `npm run smoke` | 建置後做一次 Electron 啟動檢查，需設定 `GEMINI_PET_ELECTRON` |
| `npm run replay -- <events.jsonl>` | 離線重播事件紀錄 |
| `npm run diagnose` | 唯讀查詢這台電腦上已安裝的桌寵。需先建置，並以 `AGY_EXE` 指定 `agy.exe` 的路徑 |
| `npm run validate` | 需要本倉庫沒有的 `docs/ANTIGRAVITY-INTERFACES.md`，因此無法通過 |
| `npm run install:plugin`、`npm run rollback` | 已停用，執行只會顯示錯誤；請使用安裝包 |

## 環境變數

| 變數 | 用途 |
| --- | --- |
| `GEMINI_PET_DATA` | 資料目錄 |
| `GEMINI_PET_TEST=1` | 隔離的測試模式，必須同時設定 `GEMINI_PET_DATA` |
| `AGY_BRIDGE_DATA` | 測試模式下設定後才會連線 Bridge |
| `GEMINI_PET_ELECTRON` | `electron.exe` 的路徑 |
| `GEMINI_PET_DISABLE_DCOMP=1` | 停用液態玻璃底層 |
| `GEMINI_PET_DISABLE_CDP_BRIDGE=1` | 不在 Antigravity 設定頁顯示桌寵設定 |
