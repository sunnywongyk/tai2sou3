# LookUp$ 睇數 v5.7 — Capacitor iOS App Store & Google Play 上架清單

本專案核心 UI、IndexedDB v3（含離線 WebP 收據附件、Safe-Recovery 寫入鎖定與加密 Vault 同步打包）、嚴格 CSP、WebAuthn 生物辨識、檔案匯出、App 生命週期（`appUrlOpen` 深層連結與 Android 硬體返回鍵）及主畫面 Widget 橋接已透過 `src/platform/bridge.ts` 完整抽象，打包原生 iOS / Android 時無需改寫業務邏輯。

## 1. 安裝 Capacitor 原生依賴

```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android \
  @capacitor/app @capacitor/filesystem @capacitor/share @capacitor/local-notifications \
  @capacitor/haptics @capacitor/status-bar @capacitor/splash-screen \
  @capacitor/preferences @capgo/capacitor-native-biometric
```

## 2. 初始化並同步原生工程

```bash
npm run release:check
npm run cap:init   # 首次建立 ios/ 與 android/ 原生專案
npm run cap:sync   # 每次前端更新後重新建置並同步
```

## 3. iOS Xcode 必要設定（App Store 審查必備）

1. 開啟 `ios/App/App/Info.plist`，加入 Face ID 權限與 URL Scheme (`lookup://`)：
   ```xml
   <key>NSFaceIDUsageDescription</key>
   <string>使用 Face ID 快速解鎖你的本機「睇數」帳本。</string>
   <key>CFBundleURLTypes</key>
   <array>
     <dict>
       <key>CFBundleURLSchemes</key>
       <array><string>lookup</string></array>
     </dict>
   </array>
   ```
2. 支援 iCloud Drive / 檔案 App 開啟 `.lookupbackup` 加密備份：
   - 設定 `UIFileSharingEnabled = YES` 與 `LSSupportsOpeningDocumentsInPlace = YES`，並於 `UTExportedTypeDeclarations` 註冊 `.lookupbackup`（conforms to `public.json`）。
3. 掛載原生主畫面 Widget 與完整版 Siri／捷徑 AppIntent（**必做完整版自動記帳**）：
   - 於 Xcode 新增 **App Group**：`group.hk.tai2sou3.app`（同時勾選主 App Target 與 Widget Extension Target）。
   - 新增 WidgetKit Extension，將 `native/ios/LookUpWidget/LookUpWidget.swift` 與 `QuickAddIntent.swift` 加入工程。
   - **完整版鎖屏靜默自動記帳（App Intents）**：擴充 `QuickAddIntent.swift` 支援 ① **Apple Pay 拍卡交易參數（金額／商戶／卡片）** 與 ② **App 推播通知文字解析（銀包八達通／HSBC HK／BOCHK／PayMe／AlipayHK 等）**，將待入帳紀錄寫入 App Group 共享佇列並發送本機確認通知，App 下次開啟或背景執行時自動匯入 IndexedDB，並提供一鍵 iCloud 共享捷徑連結取代 PWA Deep-Link。
   - Web 端每次 `persist()` 會自動透過 `syncNativeWidgetSnapshot()` 寫入共享 `lookup_widget_snapshot_v1`，主畫面 Widget 即自動同步淨值與今日安全可花額（並遵守私隱隱藏開關）。
4. **原生多工切換器私隱模糊**：於 `AppDelegate.swift` 實作 `applicationWillResignActive` / `applicationDidBecomeActive` 疊加 `UIVisualEffectView(.systemUltraThinMaterialDark)`，彌補 iOS PWA 無法在系統截圖前即時模糊的限制。
5. 開啟 Xcode (`npm run cap:ios`)，設定 Team Signing、Bundle ID (`hk.tai2sou3.app`) 與 App Store 1024×1024 圖示（`public/icons/icon-1024.png`）。

## 4. App Store Connect & Google Play Console 填報資料

完整中英文商店文案、關鍵字、App Privacy / Data Safety 填報對照表與審查員測試指引已預備於：
- `native/store-metadata/APP_STORE_METADATA.md`
- 商店預覽截圖範本：`public/screenshots/mobile-dashboard.png` (`540×960`)、`public/screenshots/desktop-dashboard.png` (`1280×720`)
- **Privacy Policy URL**：`https://sunnywongyk.github.io/tai2sou3/privacy.html`
- **Support URL**：`https://sunnywongyk.github.io/tai2sou3/support.html`
- **App Privacy / Data Safety**：**Data Not Collected（不收集任何用戶資料）**

