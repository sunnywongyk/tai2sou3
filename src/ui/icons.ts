import type { AccountType } from '../types/ledger.ts';

/**
 * Unified Minimalist Stroke SVG Icon Set (matching the bottom 4 navigation icons)
 * Spec: viewBox="0 0 24 24", fill="none", stroke="currentColor", stroke-width="1.8"
 */

export type IconName =
  | 'home'
  | 'analytics'
  | 'card'
  | 'settings'
  | 'eye'
  | 'eyeOff'
  | 'sun'
  | 'moon'
  | 'lock'
  | 'close'
  | 'check'
  | 'bank'
  | 'wallet'
  | 'broker'
  | 'loan'
  | 'cash'
  | 'alert'
  | 'calendar'
  | 'shield'
  | 'sparkles'
  | 'smartphone'
  | 'bolt'
  | 'download'
  | 'upload'
  | 'tag'
  | 'file'
  | 'table'
  | 'globe'
  | 'copy'
  | 'trash'
  | 'clock'
  | 'activity'
  | 'keyLock'
  | 'sliders'
  | 'deposit'
  | 'mpf'
  | 'camera'
  | 'printer'
  | 'fingerprint'
  | 'award'
  | 'list'
  | 'refresh'
  | 'filter'
  | 'bell'
  | 'search'
  | 'moreHorizontal'
  | 'chevronRight'
  | 'sort'
  | 'grip'
  | 'arrowUp'
  | 'arrowDown';

const PATHS: Record<IconName, string> = {
  home: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9.5z"/>',
  analytics: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 19h16M7 16V9m5 7V5m5 11v-4"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path stroke-linecap="round" d="M2 10h20"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path stroke-linecap="round" stroke-linejoin="round" d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l-.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"/>',
  eye: '<path stroke-linecap="round" stroke-linejoin="round" d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:
    '<path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.58 10.58a3 3 0 004.24 4.24M9.88 5.09A9.9 9.9 0 0112 5c6 0 9.5 7 9.5 7a17.2 17.2 0 01-3.17 4.28M6.61 6.61A17.3 17.3 0 002.5 12s3.5 7 9.5 7c1.6 0 3.04-.4 4.3-1.08"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path stroke-linecap="round" d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/>',
  moon: '<path stroke-linecap="round" stroke-linejoin="round" d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path stroke-linecap="round" d="M8 11V7a4 4 0 018 0v4"/>',
  close: '<path stroke-linecap="round" stroke-linejoin="round" d="M18 6L6 18M6 6l12 12"/>',
  check: '<path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>',
  bank: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 21h18M4 10h16M5 6l7-3 7 3M6 10v8m4-8v8m4-8v8m4-8v8"/>',
  wallet: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/><path stroke-linecap="round" stroke-linejoin="round" d="M16 12h5v4h-5a2 2 0 010-4z"/>',
  broker: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 17l6-6 4 4 8-8"/><path stroke-linecap="round" stroke-linejoin="round" d="M14 7h7v7"/>',
  loan: '<path stroke-linecap="round" stroke-linejoin="round" d="M7 3h7l5 5v13a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1z"/><path stroke-linecap="round" stroke-linejoin="round" d="M14 3v5h5M9 13h6M9 17h4"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path stroke-linecap="round" d="M6 12h.01M18 12h.01"/>',
  alert: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path stroke-linecap="round" d="M16 2v4M8 2v4M3 10h18"/>',
  shield: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6l7-3z"/><path stroke-linecap="round" stroke-linejoin="round" d="M9.5 12l1.8 1.8L15 10"/>',
  sparkles: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z"/><path stroke-linecap="round" stroke-linejoin="round" d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/>',
  smartphone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path stroke-linecap="round" d="M11 18h2"/>',
  bolt: '<path stroke-linecap="round" stroke-linejoin="round" d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
  download: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M17 8l-5-5-5 5M12 3v12"/>',
  tag: '<path stroke-linecap="round" stroke-linejoin="round" d="M7 7h.01M3 11l8.586 8.586a2 2 0 002.828 0l6.172-6.172a2 2 0 000-2.828L12 2H5a2 2 0 00-2 2v7z"/>',
  file: '<path stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path stroke-linecap="round" stroke-linejoin="round" d="M14 2v6h6M8 13h8M8 17h5"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path stroke-linecap="round" d="M3 10h18M9 4v16"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path stroke-linecap="round" stroke-linejoin="round" d="M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 010 18M12 3a13 13 0 000 18"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path stroke-linecap="round" stroke-linejoin="round" d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
  trash: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2"/>',
  activity: '<path stroke-linecap="round" stroke-linejoin="round" d="M3 12h4l3-7 4 14 3-7h4"/>',
  keyLock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path stroke-linecap="round" d="M8 11V7a4 4 0 018 0v4"/><circle cx="12" cy="16" r="1"/>',
  sliders: '<path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--bg-surface)"/><circle cx="15" cy="12" r="2" fill="var(--bg-surface)"/><circle cx="10" cy="18" r="2" fill="var(--bg-surface)"/>',
  deposit: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3"/><path stroke-linecap="round" d="M12 9v3l2 1"/>',
  mpf: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3l8 4v5c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V7l8-4z"/><path stroke-linecap="round" stroke-linejoin="round" d="M8 13l2.5 2.5L16 10"/>',
  camera: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 8h3l2-3h6l2 3h3a2 2 0 012 2v8a2 2 0 01-2 2H4a2 2 0 01-2-2v-8a2 2 0 012-2z"/><circle cx="12" cy="14" r="3.5"/>',
  printer: '<path stroke-linecap="round" stroke-linejoin="round" d="M6 9V4h12v5M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="6" rx="1"/>',
  fingerprint: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 11a2 2 0 012 2c0 2.5-1 5-2 7M8.5 13a3.5 3.5 0 017 0c0 3-1 5.5-2.2 7.5M5.5 13a6.5 6.5 0 0113 0c0 2-.5 4.2-1.3 6M7 6.5A8 8 0 0117 6.5"/>',
  award: '<circle cx="12" cy="9" r="5"/><path stroke-linecap="round" stroke-linejoin="round" d="M9.5 13.5L8 21l4-2 4 2-1.5-7.5"/>',
  list: '<path stroke-linecap="round" d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  refresh: '<path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-2.64-6.36M21 4v5h-5"/>',
  filter: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 5h16l-6.5 7.5v5.5l-3 1.5v-7L4 5z"/>',
  bell: '<path stroke-linecap="round" stroke-linejoin="round" d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 01-3.46 0"/>',
  search: '<circle cx="11" cy="11" r="7"/><path stroke-linecap="round" d="M20 20l-3.8-3.8"/>',
  moreHorizontal: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  chevronRight: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6"/>',
  sort: '<path stroke-linecap="round" stroke-linejoin="round" d="M7 16V4m0 0L3.5 7.5M7 4l3.5 3.5M17 8v12m0 0l3.5-3.5M17 20l-3.5-3.5"/>',
  grip: '<path stroke-linecap="round" d="M5 9h14M5 15h14"/>',
  arrowUp: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 19V5m0 0l-5 5m5-5l5 5"/>',
  arrowDown: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m0 0l-5-5m5 5l5-5"/>',
};

export function svgIcon(name: IconName, size: 'xs' | 'sm' | 'md' | 'lg' = 'sm'): string {
  return `<svg class="ui-icon ui-icon-${size}" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;
}

export function accountTypeIcon(type: AccountType, size: 'sm' | 'md' | 'lg' = 'md'): string {
  switch (type) {
    case 'wallet':
      return svgIcon('wallet', size);
    case 'broker':
      return svgIcon('broker', size);
    case 'loan':
      return svgIcon('loan', size);
    case 'cash':
      return svgIcon('cash', size);
    case 'deposit':
      return svgIcon('deposit', size);
    case 'mpf':
      return svgIcon('mpf', size);
    default:
      return svgIcon('bank', size);
  }
}

export function accountTypeTag(type: AccountType, lang?: 'zh-HK' | 'en'): string {
  const isEn = lang === 'en';
  switch (type) {
    case 'wallet':
      return isEn ? 'Wallet' : '錢包';
    case 'broker':
      return isEn ? 'Broker' : '證券';
    case 'loan':
      return isEn ? 'Loan' : '貸款';
    case 'cash':
      return isEn ? 'Cash' : '現金';
    case 'deposit':
      return isEn ? 'Deposit' : '定期';
    case 'mpf':
      return 'MPF';
    default:
      return isEn ? 'Bank' : '銀行';
  }
}
