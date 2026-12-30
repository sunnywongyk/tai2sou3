import type { AnalyticsSubTab, AssetsSubTab, LedgerState, PrimaryTab } from '../types/ledger.ts';
import { isFeatureEnabled } from '../core/ledger.ts';

export function getEnabledAssetsSubTabs(state: LedgerState): AssetsSubTab[] {
  return isFeatureEnabled(state, 'stocks') ? ['accounts', 'cards', 'stocks'] : ['accounts', 'cards'];
}

export function getEnabledAnalyticsSubTabs(state: LedgerState): AnalyticsSubTab[] {
  const tabs: AnalyticsSubTab[] = [];
  if (isFeatureEnabled(state, 'budget')) tabs.push('budget');
  tabs.push('breakdown', 'trend');
  if (isFeatureEnabled(state, 'tags')) tabs.push('tags');
  return tabs;
}

export function resolveNextSubTab<T extends string>(
  list: readonly T[],
  current: T,
  direction: 1 | -1,
  wrap: boolean
): T | null {
  if (list.length < 2) return null;
  const rawIdx = list.indexOf(current);
  const idx = rawIdx >= 0 ? rawIdx : 0;
  const nextIdx = wrap ? (idx + direction + list.length) % list.length : idx + direction;
  if (nextIdx < 0 || nextIdx >= list.length) return null;
  const candidate = list[nextIdx];
  return candidate === current ? null : candidate;
}

export type BottomTabAction = 'switch-primary' | 'scroll-top' | 'cycle-subtab' | 'noop';

export function decideBottomTabAction(params: {
  currentTab: PrimaryTab;
  targetTab: PrimaryTab;
  scrollY: number;
  msSinceTabSwitch: number;
  scrollThreshold?: number;
  cooldownMs?: number;
}): BottomTabAction {
  const scrollThreshold = params.scrollThreshold ?? 120;
  const cooldownMs = params.cooldownMs ?? 350;
  if (params.currentTab !== params.targetTab) {
    return 'switch-primary';
  }
  if (params.scrollY > scrollThreshold) {
    return 'scroll-top';
  }
  if (params.targetTab === 'assets' || params.targetTab === 'analytics') {
    if (params.msSinceTabSwitch < cooldownMs) return 'noop';
    return 'cycle-subtab';
  }
  return 'noop';
}

export function evaluateHorizontalSwipe(params: {
  dx: number;
  dy: number;
  durationMs: number;
  minDistancePx?: number;
  maxDurationMs?: number;
  directionRatio?: number;
}): 1 | -1 | 0 {
  const minDistancePx = params.minDistancePx ?? 56;
  const maxDurationMs = params.maxDurationMs ?? 650;
  const directionRatio = params.directionRatio ?? 1.5;
  if (params.durationMs <= 0 || params.durationMs > maxDurationMs) return 0;
  const absX = Math.abs(params.dx);
  const absY = Math.abs(params.dy);
  if (absX < minDistancePx) return 0;
  if (absX < absY * directionRatio) return 0;
  // Swipe left (dx < 0) advances to next sub-tab (+1); swipe right (dx > 0) returns to previous (-1)
  return params.dx < 0 ? 1 : -1;
}

export function renderSubTabDotsHtml(count: number, activeIndex: number): string {
  if (count < 2) return '';
  const safeIdx = Math.max(0, Math.min(count - 1, activeIndex));
  const dots = Array.from({ length: count }, (_, i) => `<i class="nav-sub-dot${i === safeIdx ? ' active' : ''}"></i>`).join('');
  return `<span class="nav-sub-dots" aria-hidden="true">${dots}</span>`;
}
