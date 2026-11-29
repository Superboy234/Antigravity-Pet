# Gemini Pet

Gemini Pet 是 Windows 上的 Antigravity 桌寵。它提供對話通知、快速輸入、碎碎念和本機對話連結。

## 下載與安裝

[下載 0.3.35 Windows x64 安裝包](../../releases/tag/v0.3.35)

1. 先安裝 Antigravity 桌面版與[官方 CLI](https://antigravity.google/docs/getting-started?tab=cli)。
2. 解壓 ZIP，關閉 Antigravity，雙擊 `Install.cmd` 並輸入 `Y`。首次安裝需要網路下載 Python 元件。
3. 重開 Antigravity。桌寵會隨插件啟動，也可從 Windows 通知區開啟。

此安裝包供首次安裝。背景送訊、活動讀取、單選、指令權限快捷回覆與碎碎念原生後端的驗收版本為 Antigravity **2.35.1**。其他版本依 Bridge 的相容狀態顯示功能。碎碎念需綁定自己的本機專案。

## 原始碼

| 插件 | 版本 | 用途 |
|---|---|---|
| [Antigravity Bridge](plugins/antigravity-bridge/) | 0.3.33 | 本機連線、活動、原生能力檢查與視窗導航 |
| [Gemini Desktop Pet](plugins/gemini-desktop-pet/) | 0.3.24 | 桌寵、對話通知與快速輸入 |
| [Local Conversation Links](plugins/local-conversation-links/) | 0.3.10 | 處理 `agy-local://` 對話連結 |

使用 Node.js 24，先建置 Bridge。桌寵的建置會自動同步 Bridge SDK。

```powershell
npm ci --prefix plugins/antigravity-bridge
npm run build --prefix plugins/antigravity-bridge
npm ci --prefix plugins/gemini-desktop-pet
npm run build --prefix plugins/gemini-desktop-pet
node plugins/local-conversation-links/scripts/sync-bridge-sdk.cjs
```

預建安裝包與 SHA-256 檔案放在 Releases。安裝入口與打包工具原始碼位於 [tools/release/windows-setup](tools/release/windows-setup/)，重打封存版還需該版的凍結候選與驗收紀錄。
