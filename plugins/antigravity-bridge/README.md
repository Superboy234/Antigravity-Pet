# antigravity-bridge

Gemini Pet 的本機橋接服務。它以 Antigravity 受管理 Sidecar 的形式執行，透過具名管道（named pipe）向桌寵與對話連結插件提供事件、能力狀態、背景送訊和視窗導航。

*The local bridge service of Gemini Pet: a managed Antigravity sidecar that offers events, capability status, background messaging and window navigation to the other two plugins over a named pipe. See the [English README](../../README.en.md) for the overview.*

安裝與各 Antigravity 版本的可用功能請看[主要說明](../../README.md)。

## Hooks

[`hooks.json`](hooks.json) 註冊五個觀測用 Hook，每個都執行 `node dist/hook.js <事件>`（逾時 3 秒），把下列資訊寫進本機收件匣，最後一律輸出 `{}`，不要求 Antigravity 阻擋或改寫任何動作。對話 ID 無效、輸入無法解析，或模型名稱不含 `gemini`、`argon`、`flash`、`pro` 時不會寫入。

| Hook | 用途 |
| --- | --- |
| `SessionStart` | 得知對話開始 |
| `PreInvocation` | 得知模型開始處理 |
| `PostInvocation` | 得知一次模型呼叫結束 |
| `PostToolUse` | 取得剛執行的工具名稱，顯示在桌寵卡片上 |
| `Stop` | 得知回合結束與是否出錯，用於完成／錯誤通知；仍有背景工作時桌寵顯示工作中 |

前四個事件都會讓桌寵進入思考中狀態。

寫入的欄位只有格式版本、事件 ID（SHA-256）、來源、對話 ID、時間、事件種類、工具名稱（最多 160 字元），以及出錯、全部閒置和回合開始三個旗標。

## 目錄

| 路徑 | 內容 |
| --- | --- |
| `src/` | TypeScript 原始碼；`src/tests/` 是單元測試 |
| `platform/` | Python 輔助程式：視窗導航、前景切換、介面觀察、圖片附件處理 |
| `sidecars/bridge/` | Sidecar 宣告，啟動參數由安裝程式填入 |
| `scripts/` | 對真實 Antigravity 驗收用的腳本。**部分會真的送出訊息或建立對話**，開發時不需要執行 |

## 開發

需要 Node.js 24。單元測試只使用暫存目錄與隨機管道名稱，不會連到已安裝的 Bridge。

```powershell
npm ci
npm run check   # 型別檢查
npm test        # 建置並執行單元測試
```

`npm run diagnose` 會唯讀查詢這台電腦上執行中的 Bridge。`npm run validate` 需要本倉庫沒有的 `docs/INTERFACES.md`，因此無法通過。

## 環境變數

| 變數 | 用途 |
| --- | --- |
| `AGY_BRIDGE_DATA` | 資料目錄 |
| `AGY_BRIDGE_PIPE_SCOPE` | 具名管道的識別範圍，測試用來隔離 |
| `AGY_BRIDGE_PYTHON` | 執行 `platform/` 程式的 Python |
| `AGY_BRIDGE_FFMPEG`、`AGY_BRIDGE_FFPROBE` | 影片附件使用的工具 |
