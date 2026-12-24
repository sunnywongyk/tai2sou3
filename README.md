# 睇數 Tai2Sou3 v4.4.0 — 香港全能離線理財記帳 PWA

**睇數（Tai2Sou3）** 是一款為香港人設計的 **Local-First（本機優先）** 全能理財記帳 PWA，原生支援離線操作、個人雲端端對端加密同步，並已完成 Capacitor iOS / Android 上架架構。

- **線上 PWA 試用網址（GitHub Pages）**：https://sunnywongyk.github.io/tai2sou3/
  - **iPhone / iPad**：使用 Safari 開啟 → 點擊底部「分享」→ 選擇「加入主畫面」
  - **Android**：使用 Chrome 開啟 → 點擊「安裝應用程式」

## 核心特色

- **Local-First 極致私隱**：零後端伺服器、零追蹤；所有資料儲存於本機 IndexedDB v2，並保留 7 個自動滾動還原點與 30 日交易回收筒。
- **個人雲端端對端加密同步（iCloud / Google Drive）**：內建 Web Crypto **AES-GCM 256-bit + PBKDF2**，將帳本加密成 `.t2s.enc` Vault，並支援 File System Access API 持久綁定單一同步檔。
- **App 安全密碼鎖**：SHA-256 雜湊驗證、閒置自動上鎖、背景自動模糊、5 次錯誤防暴力指數冷卻及忘記密碼安全重設流程。
- **香港專屬財務引擎**：
  - 資產淨值、多幣種戶口、貸款本息分拆、月結單校準對帳與結單鎖定。
  - 香港主流信用卡範本與自訂卡名、回贈／飛行里數月度上限重算、免息分期佔用額度及提早結清。
  - 港／美／歐多券商股票持倉（支援拆股、ETF 0% 印花稅、股價與匯率盈虧分離）。
  - 30／90 日未來現金流預警（精準按截數日／還款日歸屬卡數）、每月糧期預算、Sinking Funds 儲備基金與 MoM 環比分析。
  - 支援香港銀行 CSV 模糊去重匯入，以及兼容香港版 Excel / Apple Numbers 的 RFC-4180 UTF-8 BOM CSV 匯出。

## 本機開發與測試

```bash
npm install
npm run dev      # 啟動本機開發伺服器
npm run test     # 執行 Vitest 單元與整合測試
npm run build    # TypeScript 檢查並建置 dist/（含自動離線快取 SW）
```

## 後續封裝上架 iOS App Store / Google Play（Capacitor）

```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android
npm run cap:sync
```
