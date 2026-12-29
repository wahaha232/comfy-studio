# ComfyStudio — 遠端串接家裡 ComfyUI 的圖片 / 影片製作 App (PWA)

透過手機或電腦瀏覽器直接輸入提示詞，即時控制家裡 PC 上的 **ComfyUI** 開始製作高畫質圖片與 AI 影片。

## 核心特色

- **直接輸入提示詞即生成**：開啟 App 即可在「創作工作室」選擇 **文生圖 / 圖生圖 / 文生影片 / 圖生影片**，輸入提示詞送出，家裡 PC 立刻開工。
- **自訂 ComfyUI API Workflow 匯入**：支援匯入任何 ComfyUI `Save (API Format)` JSON，系統自動解析正向/負向提示詞、圖片上傳欄位、模型下拉選單、尺寸與種子碼，轉換為手機觸控友好的表單。
- **WebSocket 即時進度與潛空間預覽**：即時顯示目前執行節點、採樣步數進度條、即時預覽畫面與佇列數，隨時可中斷任務。
- **自動讀取家裡已安裝模型**：自動查詢 ComfyUI `/object_info`，動態填入 Checkpoint、UNET、LoRA、VAE、CLIP、Sampler 與 Scheduler 清單。
- **後端安全代理（免設 CORS）**：支援區網 LAN、Tailscale VPN、Cloudflare Tunnel（含 Access Service Token / Bearer / Basic / Custom Header），並內建選用式 App 存取密碼保護。
- **作品集與一鍵重製 (Remix)**：自動保存所有生成紀錄、完整參數與種子碼，支援圖片/影片播放、收藏、搜尋、下載原檔、一鍵套用歷史參數重新生成，以及將圖片一鍵送入「圖生圖」或「圖生影片」。
- **多主機切換與 GPU/VRAM 監控**：隨時監看家裡顯示卡 VRAM 佔用與佇列狀態，並內建 **體驗模擬器 (Demo GPU)** 讓你在連上真機前就能完整試用。
- **PWA 與原生 Android APK 支援**：除了瀏覽器 PWA，也支援直接編譯為獨立 Android APK，免架設 Node 後端即可由手機直連家裡 ComfyUI，並具備完成推播通知、一鍵存到手機/系統分享、相機直拍圖生圖/圖生影片、完整佇列管理、同步家裡 PC 紀錄、一鍵釋放 VRAM、常用提示詞快捷標籤與區網自動掃描功能。

---

## Android APK 直接安裝（免架設後端）

直接前往本專案的 **[GitHub Releases](https://github.com/wahaha232/comfy-studio/releases)** 下載最新版的 `ComfyStudio.apk` 安裝至 Android 手機：

1. 家裡 PC 啟動 ComfyUI 時加上 `--listen 0.0.0.0`（例如 `python main.py --listen 0.0.0.0 --port 8188`）。
2. 開啟手機上的 **ComfyStudio** → 進入 **「主機設定」**，可直接使用 **「區網自動偵測 ComfyUI」** 掃描同 Wi-Fi 主機，或手動填入區網 IP / Tailscale IP（`http://100.xx.xx.xx:8188`）。
3. 即可直接從手機下指令生圖/生影片，並透過 WebSocket 即時追蹤進度與潛空間預覽！

> **從 v1.0.0 更新**：v1.1.0 起改用專用正式金鑰簽章，必須先移除 v1.0.0 再安裝（App 內的主機設定、工作流與歷史會清空，家裡 PC 的檔案不受影響）；之後的版本可直接覆蓋更新。
>
> **App 直連的限制**：
> - 主機需要驗證 header（Bearer／Basic／自訂／Cloudflare Access）時，無法使用 WebSocket，看不到逐步進度與預覽圖，但完成後約 8 秒內會自動取得結果。
> - 完成通知要 App 仍在執行才會跳出；若被系統暫停，下次打開時會自動補回結果。

### 自行編譯 Android APK

```bash
cd client
npm install
npm run build
npx cap sync android
cd android
./gradlew assembleDebug
```

---

## 快速啟動（網頁 / 後端代理模式）

設定值（含 `APP_PASSWORD`）放在專案根目錄的 `.env`，範例見 `.env.example`。

### 方式一：本機 Node.js（Node 20+ / 22）

```bash
# 1. 安裝所有相依套件
npm run install:all

# 2. 開發模式（同時啟動後端 API :3001 與前端 Vite :5173）
npm run dev

# 或編譯後以單一伺服器啟動（正式模式，打開 http://localhost:3001）
npm run build
npm start
```

### 方式二：Docker Compose（適合家裡 PC / NAS 24 小時運行）

```bash
docker compose up -d --build
```

容器以一般使用者 (uid 1000) 執行；Linux 主機若 `./data` 是 root 建立的，請先執行 `sudo chown -R 1000:1000 data`。

啟動後於區網手機瀏覽器開啟 `http://<家裡PC或NAS的IP>:3001` 即可使用。

---

## 測試與發版

- 測試：`npm --prefix client test`、`npm --prefix server test`；端對端測試需要執行中的 ComfyUI：`COMFY_URL=http://127.0.0.1:8188 node client/test/e2e.ts`。
- 推送任何分支，GitHub Actions 會自動測試（含真實 ComfyUI 與 Android 模擬器）並編譯 APK。
- 發版：調高 `client/android/app/build.gradle` 的 `versionCode`／`versionName` 並推送，再執行 `gh workflow run release.yml -f publish=true -f notes="更新內容"`。

---

## 連線家裡 ComfyUI 設定教學

### 1. 家裡 PC 啟動 ComfyUI
編輯啟動腳本（如 `run_nvidia_gpu.bat`），加上 `--listen 0.0.0.0`：

```bash
python main.py --listen 0.0.0.0 --port 8188
```

接著到 ComfyStudio 的 **「家裡主機與設定」** 填入 `http://<家裡PC區網IP>:8188` 並點擊 **「測試連線」**。

### 2. 人在外面用 5G 手機連回家（推薦：Tailscale）
1. 在家裡 PC 與手機安裝免費的 [Tailscale](https://tailscale.com/) 並登入同帳號。
2. 直接將主機網址設為家裡 PC 的 Tailscale IP（例如 `http://100.xx.xx.xx:8188`），無須開路由器連接埠即可加密直連。

### 3. 綁定自有網域（Cloudflare Tunnel）
若使用 `cloudflared tunnel` 暴露 ComfyUI，可在新增主機時填入 Bearer Token 或 **Cloudflare Access Service Token**（`CF-Access-Client-Id` 與 `CF-Access-Client-Secret`），並於「外網安全存取密碼」設定登入密碼。

### 4. 如何匯入自己的 ComfyUI 工作流？
1. 在 ComfyUI 網頁版開啟右上角設定 -> 勾選 **Enable Dev mode Options（開發者模式）**。
2. 點擊 **Save (API Format)** 下載 `.json`。
3. 進入 ComfyStudio 的 **「Workflow 工作流」** 頁面拖曳上傳，勾選想在手機上調整的欄位後儲存即可！
