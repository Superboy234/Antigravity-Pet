# Gemini Pet 維護入口

使用 Node 24、npm 與 TypeScript。先讀 docs/ANTIGRAVITY-INTERFACES.md 和 docs/IMPLEMENTATION.md。

- npm ci：依 package-lock.json 安裝；Electron 官方安裝腳本可能需另外執行 node node_modules/electron/install.js。
- npm run check、npm test、npm run validate：型別、核心測試、官方插件格式。
- npm start：開發；npm run diagnose：只讀診斷。安裝用 npm run install:plugin，更新同入口。
- npm run replay -- samples/events.jsonl：離線重播。
- renderer 不能 import Node/Electron。所有 privileged 操作在 main 的明確 IPC 白名單。
- src/core.ts 不依賴作業系統；事件適配在 hook/navigation/fonts，不把版本判斷散入畫面。
- 動畫不得寫狀態檔。不要把沒有事件當作任務完成。不得保存 thinking、工具參數或密鑰。
- 角色包只有資料；動作工具不能更新任務狀態。API 破壞相容時升 apiVersion。
- 發布在 name-ver/version/ 中按語意版本保存，禁止覆寫舊 ZIP；文件與驗證紀錄必須同行。
- 真正多螢幕、權限及物理接管沒有實測時，VALIDATION.md 必須保留待測。
