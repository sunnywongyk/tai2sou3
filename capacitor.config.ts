/**
 * Capacitor 原生封裝設定（iOS App Store & Google Play 上架就緒）
 * 試用 PWA 完成後執行：
 *   npm i @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android
 *   npm run cap:sync
 */
const config = {
  appId: 'hk.tai2sou3.app',
  appName: 'LookUp$ 睇數',
  webDir: 'dist',
  bundledWebRuntime: false,
  ios: {
    contentInset: 'automatic',
    preferredContentMode: 'mobile',
    scheme: 'LookUp',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_tai2sou3',
      iconColor: '#10b981',
    },
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#101729',
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0f172a',
    },
  },
};

export default config;
