# local-conversation-links

處理 `agy-local://` 連結，在這台電腦的 Antigravity 中開啟指定對話或新對話。

*Handles `agy-local://` links by opening the given conversation, or a new one, in Antigravity on this machine. See the [English README](../../README.en.md) for the overview.*

安裝請看[主要說明](../../README.md)。

## 連結格式

| 連結 | 動作 |
| --- | --- |
| `agy-local://conversation/<小寫標準 UUID>` | 開啟該對話 |
| `agy-local://new` | 開啟新對話畫面 |

`agy-local://new/` 結尾的斜線與協定名稱的大小寫可以接受。其他寫法一律拒絕，包括查詢參數、fragment、提示詞和超過 256 個字元的連結。

處理流程：Windows 啟動 `receive.py`，由它把連結放入佇列；`broker.py` 再次檢查格式後，經 `bridge-client.cjs` 交給 [`antigravity-bridge`](../antigravity-bridge/) 核對對話並切換視窗。全程不經過 shell。

## 目錄

| 路徑 | 內容 |
| --- | --- |
| `link/` | 接收、解析、佇列、broker 視窗與 Bridge 用戶端 |
| `scripts/sync-bridge-sdk.cjs` | 從已建置的 Bridge 複製 SDK 到 `link/bridge-sdk/` |
| `scripts/manage.py` | 只有 `validate` 與 `diagnose` 可用；安裝類動作已停用，請使用安裝包 |
| `sidecars/broker/` | Sidecar 宣告，啟動參數由安裝程式填入 |
| `skills/conversation-links/` | 給代理使用的說明 |
| `tests/` | 佇列測試 |

## 開發

執行時需要 Python 3.14（安裝包附帶的版本）與 Node.js 24。測試只用標準函式庫，不需要安裝 `requirements.lock`，也不會註冊協定。在倉庫根目錄執行：

```powershell
python -m unittest discover -s plugins/local-conversation-links/tests -v
```

`requirements.lock` 列出連結代理執行時需要的套件；安裝包使用的版本另外固定在 [`python-dependencies.json`](../../tools/release/windows-setup/python-dependencies.json)。

環境變數 `AGY_LINK_DATA` 指定資料目錄，`AGY_LINK_NODE` 指定執行 `bridge-client.cjs` 的 `node.exe`。
