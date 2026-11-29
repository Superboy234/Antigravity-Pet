---
name: conversation-links
description: Create a local deep link to a known Antigravity conversation using the installed Local Conversation Links plugin.
---

# 本機對話連結

已知對話 ID 時可產生 `agy-local://conversation/<小寫標準 UUID>`。只適用本機已安裝此插件的 Windows 使用者，不是可公開分享的雲端網址。

插件優先比對 UI 中的實際對話 URL；找不到時透過 App 的搜尋欄填入精確 ID，選取顯示該 ID 的唯一結果，並驗證最後網址。不傳送訊息、不接受 prompt 或 shell 參數、不核准權限。找不到或有歧義就回退手動選取，不猜測座標或同名對話。
