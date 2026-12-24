import type { LedgerState } from '../types/ledger.ts';
import { DEFAULT_FX_RATES } from './money.ts';

export interface LiveFxSyncResult {
  ok: boolean;
  updatedCount: number;
  skippedLocked: string[];
  updatedAt?: string;
  error?: string;
}

const FX_ENDPOINT = 'https://open.er-api.com/v6/latest/HKD';

/**
 * Safely fetches daily HKD-based reference FX rates with strict timeout & schema validation.
 * Never overwrites currencies locked in `state.fxManualOverrides`.
 */
export async function fetchLiveFxRates(
  state: LedgerState,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveFxSyncResult> {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, updatedCount: 0, skippedLocked: [], error: '目前環境不支援網絡請求' };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;

  try {
    const res = await fetchImpl(FX_ENDPOINT, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) {
      return { ok: false, updatedCount: 0, skippedLocked: [], error: `匯率服務回應異常（HTTP ${res.status}）` };
    }
    const json = (await res.json()) as { result?: string; rates?: Record<string, unknown> };
    if (!json || typeof json.rates !== 'object' || !json.rates) {
      return { ok: false, updatedCount: 0, skippedLocked: [], error: '匯率資料格式不正確' };
    }

    let updatedCount = 0;
    const skippedLocked: string[] = [];
    const knownCodes = new Set(Object.keys(DEFAULT_FX_RATES));

    for (const [code, hkdToForeign] of Object.entries(json.rates)) {
      const upper = code.toUpperCase();
      if (upper === 'HKD' || !knownCodes.has(upper)) continue;
      const num = Number(hkdToForeign);
      if (!Number.isFinite(num) || num <= 0) continue;
      // Convert 1 HKD = X Foreign -> 1 Foreign = (1 / X) HKD
      const hkdPerForeign = Number((1 / num).toFixed(6));
      if (!Number.isFinite(hkdPerForeign) || hkdPerForeign <= 0 || hkdPerForeign > 100_000) continue;

      if (Number(state.fxManualOverrides?.[upper] || 0) > 0) {
        skippedLocked.push(upper);
        continue;
      }
      state.fxRates[upper] = hkdPerForeign;
      updatedCount++;
    }

    state.fxUpdatedAt = new Date().toISOString();
    return { ok: true, updatedCount, skippedLocked, updatedAt: state.fxUpdatedAt };
  } catch (err) {
    const msg = (err as Error)?.name === 'AbortError' ? '連線逾時，已維持現有離線匯率' : '無法連線至匯率服務，請檢查網絡';
    return { ok: false, updatedCount: 0, skippedLocked: [], error: msg };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
