# 旅遊記帳

一趟旅遊、一個人記帳。三秒記下「誰、付了什麼、多少錢」，資料自動存進你的
Google 試算表，手機上看到的是漂亮的卡片清單與統計圖。

- **前端**：純 HTML / CSS / JS，無框架、無建置步驟
- **後端**：Google Apps Script（免費、免主機、免登入設定）
- **資料**：存在你自己的 Google 試算表
- **照片**：收據照片壓縮後只存在手機本機（IndexedDB），不上傳
- **離線可用**：沒網路照樣記，有網路自動補同步；可加到手機主畫面像 App 一樣

---

## 目錄結構

```
expense-app/
├── www/                      ← 這個資料夾就是整個 App
│   ├── index.html
│   ├── app.css
│   ├── app.js
│   ├── sw.js                 ← Service Worker（離線）
│   ├── manifest.webmanifest  ← 加到主畫面用
│   └── icons/                ← App 圖示
├── google-apps-script/
│   └── Code.gs               ← 貼進 Google 試算表的後端程式
├── scripts/                  ← 開發用工具（產圖示、截圖），使用者不用理它
└── README.md
```

---

## 設定步驟（第一次，約 10 分鐘）

### 第 1 步：建立試算表並貼上後端程式

1. 開一個新的 [Google 試算表](https://sheets.new)
2. 上方選單 **擴充功能 → Apps Script**
3. 把左邊預設的 `Code.gs` 內容整份刪掉，貼上本專案
   [`google-apps-script/Code.gs`](google-apps-script/Code.gs) 的全部內容
4. **設定通關密語（重要）**：找到最上方這一行，把引號裡改成你自己的一組密語：
   ```js
   var SECRET = '';   // ← 改成你自己的通關密語，例如 'travel2026kk'
   ```
   例如改成 `var SECRET = 'travel2026kk';`。這組密語等於資料的鑰匙，之後要填進 App。
5. 按上方的 **儲存**（磁片圖示）

> 資料表（「記帳資料」「付款人」兩張）會在第一次記帳時自動建立，你不用手動開。
>
> ⚠️ 你在這裡改的密語是貼在「你自己的」Apps Script 裡，只存在 Google 端。
> **請不要**把含有真實密語的 `Code.gs` 貼回 GitHub 或公開出去 —— 公開 repo 裡的版本
> 永遠保持 `SECRET = ''`（空的）。

### 第 2 步：部署成網頁應用程式

1. 右上角 **部署 → 新增部署作業**
2. 齒輪圖示選 **網頁應用程式**
3. 設定：
   - **說明**：隨意（例如「旅遊記帳 v1」）
   - **執行身分**：**我**
   - **具有存取權的使用者**：**任何人** ← 這項一定要選「任何人」，App 才連得上
4. 按 **部署**，第一次會跳出授權，依指示允許（會出現「Google 尚未驗證這個應用程式」，
   點 **進階 → 前往「未驗證」的專案**，那是你自己寫的程式，安全）
5. 複製產生的 **網頁應用程式網址**，結尾長這樣：
   `https://script.google.com/macros/s/AKfy……/exec`

### 第 3 步：把網址貼進 App

1. 用手機瀏覽器打開 App（見下方「怎麼開 App」）
2. 進 **設定** 分頁 → **Google 試算表連線**
3. 貼上剛剛的網址，並在下面填入第 1 步設定的**通關密語**（要一模一樣）
4. 按 **儲存並測試**，看到「連線成功（密語已啟用）」就完成了

之後每次記帳都會自動同步，不用再設定。

---

## 怎麼開 App

因為 App 需要透過網址（http/https）打開，直接雙擊 `index.html` 是不行的
（Service Worker、相機、IndexedDB 都需要正式網址）。三種方式擇一：

### 方式 A：免費靜態空間（推薦，手機隨時能開）

把 `www/` 資料夾丟到任一免費靜態網站服務，得到一個網址：

- **Cloudflare Pages** / **Netlify** / **Vercel** / **GitHub Pages** 都可以，拖曳 `www` 上傳即可
- 例：Netlify 直接把 `www` 資料夾拖進 <https://app.netlify.com/drop>，幾秒就有網址

拿到網址後在手機瀏覽器打開，即可使用。

### 方式 B：本機測試（電腦上先看看）

```bash
cd www
python3 -m http.server 8787
```

瀏覽器開 <http://localhost:8787>。（本機 localhost 相機、Service Worker 也能運作。）

---

## 加到手機主畫面（用起來像真的 App）

打開 App 網址後：

- **iPhone（Safari）**：分享鈕 → **加入主畫面**
- **Android（Chrome）**：右上角 ⋮ → **安裝應用程式 / 加到主畫面**

之後從主畫面圖示打開，就是**全螢幕、沒有網址列**，跟一般 App 一樣。

---

## 使用說明

- **記一筆**：右下角 **＋** → 填項目、金額、選付款人 → 完成。只要三格必填。
- **新增付款人**：記帳畫面「誰付的」那排點 **＋ 新增**，或到設定頁管理。
- **收據照片**：新增時展開「備註與照片」可拍照或選圖；清單上有照片的項目會顯示縮圖，
  點縮圖看大圖。
- **編輯／刪除**：點清單任一筆即可修改或刪除。
- **統計**：看「誰付了多少」佔比與「每日花費」柱狀圖。
- **匯出**：設定頁可匯出 CSV（Excel 開沒亂碼）。

## 安全性

- **程式碼公開沒關係**：這個網頁是純前端，連到你試算表的鑰匙（Apps Script 網址 + 通關密語）
  存在你手機裡，**不在** GitHub 的程式碼裡。別人打開你的公開網址，看到的是一個沒連到
  任何資料的空殼。
- **兩把鑰匙缺一不可**：要動你的資料，得同時知道「網址」和「通關密語」。網址不公開、
  密語只在你腦中與手機裡，就是安全的。
- **請當密碼保管**：不要把網址或密語貼到公開群組；截圖分享 App 畫面時，記得遮掉設定頁。
- **萬一外洩**：改 `Code.gs` 的 `SECRET` 換一組密語（舊密語立刻失效），或到 Apps Script
  重新部署換網址。

### 幾個要知道的點

- **只有你這支手機記帳**（依你的需求設定）。資料存在 Google 試算表，換手機重新貼上
  同一個網址就能看到全部帳目。
- **照片只在本機**：清除瀏覽器資料或換手機，照片會不見，但**文字帳目在試算表裡是安全的**。
  設定頁可看照片佔用空間。
- **沒網路也能記**：記錄先存手機，狀態列會顯示「待同步」，一有網路自動補送。
- Apps Script 免費版每次請求有 1～3 秒延遲屬正常，App 已做本機快取，開啟不會等。

---

## 之後想包成 APK

現在這個 PWA「加到主畫面」其實已經很接近 App 體驗。若日後真的要一個可安裝的
`.apk` 檔，最省事的路是用 [Capacitor](https://capacitorjs.com/) 把 `www/` 直接包起來：

```bash
# 需先安裝 JDK 17 與 Android SDK
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init 旅遊記帳 com.example.travelexpense --web-dir=www
npx cap add android
npx cap sync
cd android && ./gradlew assembleDebug
# APK 產出在 android/app/build/outputs/apk/debug/app-debug.apk
```

`www/` 這份程式不用改，Capacitor 會原封不動包進去。需要時再處理即可。
