# Antigravity Bridge 維護規則

- Node 24、TypeScript；npm ci、npm run check、npm test、npm run validate。
- 原生接口集中於此，renderer 只用版本化 typed IPC。不得提供 raw RPC 入口。
- 只用受管理 sidecar 自身繼承的 loopback 地址與 CSRF；不得掃描端口、其他程序環境或憑證。
- 不讀取未公開思考鏈，不修改 App 程式或資料庫，不核准工具。Hooks 為 observational；目前沒有 PreToolUse。
- 模型／政策只取原生白名單偏好，不發明 EAGER 等寬鬆預設。缺模型在建立前失敗。
- ACK 只代表接受；未知結果或重啟不重送。記錄副作用 ID，不記錄提示、回答或工具參數。
- 能力須核對出貨雜湊與逐項 live proof。測試模式不得出現在正式安裝設定。
- 版本不可覆寫，診斷保留七天，正式升級需整套桌寵／bridge／相容導航遷移與還原驗收。
