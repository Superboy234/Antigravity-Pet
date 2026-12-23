---
name: conversation-links
description: Create a local deep link to a known Antigravity conversation using the installed Local Conversation Links plugin.
---

# 本機對話連結

已知對話 ID 時可產生 `agy-local://conversation/<小寫標準 UUID>`。只適用本機已安裝此插件的 Windows 使用者，不是可公開分享的雲端網址。`agy-local://new` 會開啟空白的新對話。

插件優先比對 UI 中的實際對話 URL；找不到時捲動側欄、展開對話所屬專案、暫時切換「僅已歸檔」篩選繼續尋找，之後還原側欄狀態，並驗證最後網址。部分 App 版本還會查找對話紀錄頁。全程不輸入文字、不傳送訊息、不接受 prompt 或 shell 參數、不核准權限。找不到或有歧義就回報失敗，由使用者手動開啟，不猜測座標或同名對話。
