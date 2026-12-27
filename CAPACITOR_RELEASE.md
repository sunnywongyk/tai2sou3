# LookUp$ 睇數 v5.3 — Capacitor iOS App Store & Google Play 上架清單

本專案核心 UI、IndexedDB v3（含離線 WebP 收據附件與加密 Vault 同步打包）、嚴格 CSP、WebAuthn 生物辨識與檔案匯出已透過 `src/platform/bridge.ts` 完整抽象，打包原生 iOS / Android 時無需改寫業務邏輯。

## 1. 安裝 Capacitor 原生依賴

```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android \
  @capacitor/filesystem @capacitor/share @capacitor/local-notifications \
  @capacitor/haptics @capacitor/status-bar @capacitor/splash-screen \
  @capgo/capacitor-native-biometric
```

## 2. 初始化並同步原生工程

```bash
npm run build
npx cap add ios
npx cap add android
npm run cap:sync
```

## 3. iOS Xcode 必要設定（App Store 審查必備）

1. 開啟 `ios/App/App/Info.plist`，加入 Face ID 權限說明：
   ```xml
   <key>NSFaceIDUsageDescription</key>
   <string>使用 Face ID 快速解鎖你的本機「睇數」帳本。</string>
   ```
2. 支援 iCloud Drive / 檔案 App 開啟 `.t2s.enc` 加密備份：
   - 設定 `UIFileSharingEnabled = YES` 與 `LSSupportsOpeningDocumentsInPlace = YES`。
3. 開啟 Xcode (`npx cap open ios`)，設定 Team Signing、Bundle ID (`hk.tai2sou3.app`) 與 App Store 1024×1024 圖示（`public/icons/icon-1024.png`）。

## 4. App Store Connect & Google Play Console 填報資料

- **App Name**：`LookUp$ 睇數`
- **Subtitle (iOS)**：`記賬．卡數．股票．睇實自己盤數`
- **Keywords (iOS)**：`記帳,記賬,個人理財,信用卡,卡數,回贈,里數,股票,資產,預算,AA分帳,離線,香港`
- **Privacy Policy URL**：`https://sunnywongyk.github.io/tai2sou3/privacy.html`
- **Support URL**：`https://sunnywongyk.github.io/tai2sou3/support.html`
- **App Privacy / Data Safety**：**Data Not Collected（不收集任何用戶資料）**
- **審查備忘（Guideline 4.2）**：送審說明中強調原生 Face ID 生物辨識鎖、原生本機信用卡還款排程通知、原生 Share Sheet 匯出 AES-256 `.t2s.enc` 加密備份與完整離線運作能力。
