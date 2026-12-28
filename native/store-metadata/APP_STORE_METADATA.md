# LookUp$ 睇數 — App Store & Google Play 上架文案與合規填報套組 (v5.5)

本文件收錄可直接貼入 **App Store Connect** 與 **Google Play Console** 嘅雙語上架文案、關鍵字、私隱標籤聲明與審查測試指引。

---

## 1. 繁體中文（香港 zh-HK）上架資訊

- **App 名稱**：`LookUp$ 睇數`
- **副標題 (iOS, ≤30 字)**：`記賬．卡數．股票．個人理財`
- **簡短說明 (Google Play, ≤80 字)**：`專為香港人設計嘅離線記帳、信用卡回贈／里數、港美股持倉、定期與 MPF 全能理財工具。零廣告、零追蹤、端對端加密備份。`
- **宣傳文字 (iOS Promotional Text)**：
  > 專為香港理財習慣打造：精明揀卡軍師、Apple Pay 1 秒記帳、港美歐股即時報價與浮盈拆解、定期存款到期結算、MPF 強積金與 AES-256 個人雲端加密備份。
- **關鍵字 (iOS, ≤100 字元)**：
  `記帳,記賬,理財,信用卡,卡數,回贈,里數,股票,港股,美股,MPF,強積金,定期,預算,AA分帳,離線,香港`

### 完整介紹（繁體中文）

**睇實自己盤數，無需交出銀行密碼。**

**LookUp$ 睇數** 係一款專為香港人日常理財習慣而設嘅 **Local-First（本機優先）** 個人財務管理 App。無論係每日食飯 AA 分帳、多張信用卡截數還款、港美股持倉浮盈，定係定期存款同 MPF 強積金，一個 App 幫你清清楚楚睇實淨資產。

**核心功能亮點：**
- **3 秒極速記帳**：內建商戶自動記憶、單筆多分類拆帳、AA 分帳／公司代墊報銷追蹤、本機壓縮收據相片，以及 iOS 捷徑 Apple Pay 拍卡即記。
- **香港信用卡神器**：內建主流香港銀行信用卡回贈／里數範本（HSBC、恒生、渣打、Citi、Mox、AE 等）、每月截數自動結轉、免息分期額度扣減，以及「精明揀卡軍師」即時幫你計邊張卡扣埋外幣手續費最抵簽。
- **港美歐多券商股票追蹤**：支援富途、IBKR、老虎、微牛及銀行證券戶口專屬費率，支援一鍵抓取港／美／A 股延遲報價、單日升跌、移動平均／攤薄成本與股價／匯兌浮盈拆解。
- **香港專屬資產管理**：支援多幣種銀行戶口（含負結餘透支）、八達通／PayMe／AlipayHK 電子錢包、定期存款到期一鍵本息回流，以及 MPF 強積金獨立資產配置圖。
- **月度預算與現金流預測**：今日安全可花金額（Safe-to-Spend）、月曆無消費日打卡、固定訂閱年度透視（Burn Rate）、30／90 日現金流預測及一鍵列印 PDF 月結報告。
- **極致私隱與個人雲端加密**：100% 本機 IndexedDB 儲存、零廣告、零行為追蹤、無需註冊帳號。支援 PBKDF2 + AES-GCM-256 端對端加密 `.t2s.enc` 個人雲端備份（可存入你嘅 iCloud Drive 或 Google Drive）及多機智慧合併。

---

## 2. English (en-US / en-GB) Store Listing

- **App Name**: `LookUp$ — HK Finance & Ledger`
- **Subtitle (iOS)**: `Budget, Cards, Stocks & Net Worth`
- **Short Description (Google Play)**: `Offline-first personal finance tracker for Hong Kong: smart card rewards, HK/US stocks, time deposits, MPF & AES-256 encrypted sync.`
- **Keywords (iOS)**: `budget,expense,tracker,credit card,rewards,miles,stocks,portfolio,net worth,offline,hong kong,mpf`

### Full Description (English)

**Stay on top of your entire financial picture — without ever handing over bank passwords.**

**LookUp$** is a privacy-first, offline-capable personal finance companion crafted for Hong Kong's unique banking ecosystem. Track daily expenses, credit card statements & rewards, multi-broker HK/US stock portfolios, fixed deposits, and MPF in one clean ledger.

- **Effortless Tracking**: Quick popup calculator, merchant auto-categorization, split categories, AA / reimbursable tracking, offline WebP receipt photos, and iOS Shortcuts Apple Pay automation.
- **Hong Kong Credit Card Mastery**: Built-in HK card reward & miles presets, automatic statement rollover, installment credit-limit tracking, and a live "Best Card Advisor" calculating net rewards after FX fees and monthly caps.
- **Multi-Broker Stock Portfolio**: Custom HK/US fee profiles (Futu, IBKR, Tiger, Webull, banks), optional one-click delayed quotes (HK/US/CN), daily % change, and price vs. FX P&L attribution.
- **Complete Net Worth**: Multi-currency bank accounts, e-wallets, matured fixed-deposit settlement, MPF tracking, Safe-to-Spend daily allowance, 30/90-day cashflow forecast, and printable PDF reports.
- **Zero-Tracking Privacy**: 100% local-first storage with PIN + Face ID / Touch ID lock and client-side AES-GCM-256 encrypted `.t2s.enc` vaults you own in your own iCloud Drive or Google Drive.

---

## 3. App Privacy Nutrition Label & Google Play Data Safety

| 審查項目 | 填報選項 | 說明 |
|---|---|---|
| **Data Collected (iOS)** | **Data Not Collected** | 所有財務資料、收據與設定均只儲存在用戶裝置本機；開發者不設任何收集伺服器。 |
| **Data Shared with Third Parties (Android)** | **No data shared with third parties** | 不含廣告 SDK、不含 Analytics／Crashlytics 追蹤器。 |
| **Optional Network Requests** | Read-only public market data | 僅在用戶主動點擊或啟用開關時，向公開免驗證端點（`open.er-api.com` 匯率、`qt.gtimg.cn` 股票延遲報價、GitHub Pages 公開規則範本）作唯讀查詢，**零個人財務資料外傳**；且可於「設定 → 功能模組開關」關閉即時股票報價。 |
| **Privacy Policy URL** | `https://sunnywongyk.github.io/tai2sou3/privacy.html` | 支援繁體中文及英文完整聲明 |
| **Support URL** | `https://sunnywongyk.github.io/tai2sou3/support.html` | 含使用教學、去識別化診斷與回報指引 |

---

## 4. App Review Notes（給 Apple / Google 審查員的測試指引）

> **No Sign-In Required**: LookUp$ is 100% local-first and requires no account registration.
>
> **Fastest way to review all features**:
> 1. Launch the app and tap **"先載入示範帳本體驗" (Load Demo Ledger)** on the onboarding screen.
> 2. This immediately populates sample Hong Kong bank accounts, credit cards, recurring schedules, fixed deposits, MPF, and HK/US stock holdings.
> 3. Test native features:
>    - **Assets → Credit Cards**: tap card reminder to test native local notifications / calendar export.
>    - **Settings → Security**: enable 6-digit PIN + Face ID / Biometric unlock.
>    - **Settings → Encrypted Cloud Vault**: export an AES-GCM-256 `.t2s.enc` encrypted backup via the native Share Sheet.
> 4. **Guideline 4.2 (Minimum Functionality)**: Includes native Biometric Auth, Local Notifications, Haptic Feedback, Share Sheet file export, iOS WidgetKit Home Screen Widget, and AppIntents Siri/Shortcuts integration, with full offline execution.
