---
name: pet-workflow
description: Follow public Gemini task activity and optionally play declared desktop character actions.
---

# Gemini 桌寵工作流程

桌寵顯示公開進度、工具名稱與工作生命週期，不讀取或重建完整私有思考鏈。

插件註冊名稱是 pet-actions，但 Antigravity 實際工具伺服器名稱為 gemini-desktop-pet_pet-actions。先檢查實際工具描述，再使用 list_actions 或 play_action({"actionId":"wave"})；不要猜成 ServerName=pet-actions，也不要用 action 代替 actionId。這些工具只改角色動畫，不表示工作完成，不操作桌面、不核准權限。

有需要才播放特殊動作；不要每次事件都呼叫工具或用重複動作增加延遲。等待使用者與錯誤優先於裝飾動作。主程式會自動根據事件切換正常工作動畫。

桌寵跟進由使用者明確傳送到指定對話；逾時不要自動重送。權限核准仍在 Antigravity 原介面。
